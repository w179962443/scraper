"""Offline project relocation. Only run --apply after closing ChatGPT/Codex.

No downloads, uploads, recursive deletes, or changes to conversation IDs/text.
"""
import argparse
import copy
import hashlib
import json
import os
import pathlib
import re
import sqlite3
import subprocess
import tempfile
import time
import tomllib


class PathMap:
    def __init__(self, source, target):
        self.old = str(source).replace('\\', '/').rstrip('/')
        self.new = str(target).replace('\\', '/').rstrip('/')
        root = r'[\\/]+'.join(re.escape(x) for x in self.old.split('/'))
        qualifier = r'(?P<qual>(?:[\\/]{2}\?[\\/]+)?)' if re.match(r'^[A-Za-z]:', self.old) else '(?P<qual>)'
        pattern = qualifier + '(?P<root>' + root + ')'
        self.prefix_re = re.compile('^' + pattern + r'(?=$|[\\/])', re.I)
        # A space or non-ASCII suffix may be part of a sibling directory name.
        # Ambiguous prose remains unchanged; exact/quoted/end-of-line paths work.
        self.text_re = re.compile(r'(?<![A-Za-z0-9_\\/])' + pattern + r'''(?=$|[\\/"'`<>\r\n])''', re.I)

    def _replace(self, match):
        sep = re.search(r'[\\/]+', match.group('root')).group()
        return match.group('qual') + self.new.replace('/', sep)

    def prefix(self, value):
        return self.prefix_re.sub(self._replace, value, count=1)

    def text(self, value):
        return self.text_re.sub(self._replace, value)

    def tree(self, value):
        if isinstance(value, str):
            return self.prefix(value)
        if isinstance(value, list):
            return [self.tree(x) for x in value]
        if isinstance(value, dict):
            out = {}
            for key, item in value.items():
                new_key = self.prefix(key)
                if new_key in out:
                    raise RuntimeError('Path rewrite would collide with another metadata key')
                out[new_key] = self.tree(item)
            return out
        return value


def rewrite_policy(value, mapper):
    if not isinstance(value, str):
        return mapper.tree(value)
    obj = json.loads(value)
    changed = mapper.tree(obj)
    return value if changed == obj else json.dumps(changed, ensure_ascii=False, separators=(',', ':'))


def rewrite_global(obj, mapper):
    out = copy.deepcopy(obj)
    for key in ('electron-saved-workspace-roots', 'active-workspace-roots',
                'thread-workspace-root-hints', 'thread-projectless-output-directories', 'thread-writable-roots'):
        if key in out:
            out[key] = mapper.tree(out[key])
    for project in out.get('local-projects', {}).values():
        if isinstance(project, dict) and 'rootPaths' in project:
            project['rootPaths'] = mapper.tree(project['rootPaths'])
    return out


def rewrite_config(text, mapper):
    # Only project trust-table paths; never saved prompts, comments or settings.
    pattern = r'''^(\s*\[projects\.)("(?:[^"\\]|\\.)*"|'[^']*')(\]\s*(?:\#.*)?$)'''
    def replace(match):
        token = match[2]
        old = tomllib.loads('value = ' + token)['value']
        new = mapper.prefix(old)
        if old == new:
            return match[0]
        quoted = "'" + new + "'" if token.startswith("'") else json.dumps(new, ensure_ascii=False)
        return match[1] + quoted + match[3]
    result = re.sub(pattern, replace, text, flags=re.M)
    tomllib.loads(result)
    return result


def rewrite_environment(text, mapper):
    text = re.sub(r'<(cwd|path)>([^<>]*)</\1>',
                  lambda m: '<' + m[1] + '>' + mapper.prefix(m[2]) + '</' + m[1] + '>', text)
    return re.sub(r'<workspace_roots>.*?</workspace_roots>',
                  lambda block: re.sub(r'<root>([^<>]*)</root>',
                                       lambda m: '<root>' + mapper.prefix(m[1]) + '</root>', block[0]),
                  text, flags=re.S)


def rewrite_record(record, mapper):
    out = copy.deepcopy(record)
    payload = out.get('payload')
    if not isinstance(payload, dict):
        return out
    if out.get('type') in ('session_meta', 'turn_context'):
        for key in ('cwd', 'workspace_roots', 'runtime_workspace_roots', 'permission_profile',
                    'file_system_sandbox_policy', 'sandbox_policy'):
            if key in payload:
                value = payload[key]
                if key.endswith('policy'):
                    payload[key] = rewrite_policy(value, mapper)
                else:
                    payload[key] = mapper.tree(value)
    elif out.get('type') == 'response_item' and payload.get('role') == 'user':
        for part in payload.get('content', []):
            if not isinstance(part, dict) or not isinstance(part.get('text'), str):
                continue
            text = part['text']
            if re.fullmatch(r'\s*<environment_context>.*</environment_context>\s*', text, flags=re.S):
                # Only complete generated context parts and known path tags.
                text = rewrite_environment(text, mapper)
            if text.startswith('# AGENTS.md instructions for '):
                match = re.search(r'</INSTRUCTIONS>\s*(<environment_context>.*</environment_context>)\s*$', text, flags=re.S)
                if match:
                    text = text[:match.start(1)] + rewrite_environment(match[1], mapper) + text[match.end(1):]
                first, sep, rest = text.partition('\n')
                marker = '# AGENTS.md instructions for '
                text = marker + mapper.prefix(first[len(marker):]) + sep + rest
            part['text'] = text
    return out


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inventory(root):
    result = {}
    def fail_walk(error):
        raise error
    for current, dirs, files in os.walk(root, followlinks=False, onerror=fail_walk):
        for name in dirs + files:
            path = pathlib.Path(current) / name
            st = path.lstat()
            if path.is_symlink() or getattr(st, 'st_file_attributes', 0) & 0x400:
                raise RuntimeError('Reparse/symbolic links require a separate migration plan')
            relative = path.relative_to(root).as_posix()
            if path.is_dir():
                result[relative + '/'] = None
            else:
                h = hashlib.sha256()
                with path.open('rb') as stream:
                    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                        h.update(chunk)
                result[relative] = {'bytes': st.st_size, 'sha256': h.hexdigest()}
    return result


def atomic_write(path, data):
    temp = None
    try:
        with tempfile.NamedTemporaryFile(prefix='.codex-relocation-', dir=path.parent, delete=False) as stream:
            temp = pathlib.Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    finally:
        if temp and temp.exists():
            temp.unlink()  # Only this invocation's known temporary file.


def reject_reparse(path):
    for component in (path, *path.parents):
        try:
            st = component.lstat()
        except FileNotFoundError:
            continue
        if component.is_symlink() or getattr(st, 'st_file_attributes', 0) & 0x400:
            raise RuntimeError('Reparse/symbolic paths require a separate migration plan')


def running_apps():
    if os.name != 'nt':
        raise RuntimeError('This offline launcher supports Windows only')
    command = "Get-Process -Name 'ChatGPT','Codex','codex' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessName -Unique"
    run = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command],
                         capture_output=True, text=True, timeout=20)
    if run.returncode not in (0, 1):
        raise RuntimeError('Cannot verify application process state')
    return [x.strip() for x in run.stdout.splitlines() if x.strip()]


class Migrator:
    def __init__(self, source, target, home, backups, process_check=running_apps, stage_hook=None):
        self.source = pathlib.Path(os.path.abspath(source))
        self.target = pathlib.Path(os.path.abspath(target))
        self.home = pathlib.Path(os.path.abspath(home))
        self.backups = pathlib.Path(os.path.abspath(backups))
        self.mapper = PathMap(self.source, self.target)
        self.process_check = process_check
        self.stage_hook = stage_hook or (lambda stage: None)

    def preflight(self):
        for path in (self.source, self.target, self.home, self.backups,
                     self.home / 'state_5.sqlite', self.home / 'memories_1.sqlite'):
            reject_reparse(path)
        if not self.source.is_dir():
            raise RuntimeError('Source directory is missing')
        if self.target.exists():
            raise RuntimeError('Target already exists; no files will be merged or overwritten')
        if self.source == self.source.parent or self.target == self.target.parent:
            raise RuntimeError('A drive root cannot be migrated')
        if self.source in self.target.parents or self.target in self.source.parents:
            raise RuntimeError('Source and target cannot contain one another')
        if self.source.drive.lower() != self.target.drive.lower():
            raise RuntimeError('Source and target must be on the same volume')
        ancestor = self.target.parent
        while not ancestor.exists():
            ancestor = ancestor.parent
        if self.source.stat().st_dev != ancestor.stat().st_dev:
            raise RuntimeError('Source and target resolve to different volumes')
        if self.source.is_symlink() or getattr(self.source.lstat(), 'st_file_attributes', 0) & 0x400:
            raise RuntimeError('Source is a reparse point')
        if not self.home.is_dir() or not (self.home / 'state_5.sqlite').is_file():
            raise RuntimeError('Codex metadata database is missing')

    def text_edits(self):
        edits = []
        candidates = [('.codex-global-state.json', 'json'), ('.codex-global-state.json.bak', 'json'),
                      ('config.toml', 'toml'), ('AGENTS.md', 'memory')]
        for folder in ('sessions', 'archived_sessions'):
            candidates += [(str(p.relative_to(self.home)), 'session') for p in (self.home / folder).rglob('*.jsonl')]
        candidates += [(str(p.relative_to(self.home)), 'memory') for p in (self.home / 'memories').rglob('*') if p.is_file()]
        for relative, kind in candidates:
            path = self.home / relative
            if not path.is_file():
                continue
            reject_reparse(path)
            before = path.read_bytes()
            try:
                text = before.decode('utf-8-sig')
            except UnicodeError:
                if kind == 'memory':
                    continue
                raise RuntimeError('Metadata is not UTF-8')
            if kind == 'json':
                obj = json.loads(text)
                changed = rewrite_global(obj, self.mapper)
                after = text if changed == obj else json.dumps(changed, ensure_ascii=False, indent=2) + '\n'
            elif kind == 'session':
                lines = []
                for line in text.splitlines(keepends=True):
                    obj = json.loads(line)
                    changed = rewrite_record(obj, self.mapper)
                    ending = '\r\n' if line.endswith('\r\n') else '\n' if line.endswith('\n') else ''
                    lines.append(line if changed == obj else json.dumps(changed, ensure_ascii=False, separators=(',', ':')) + ending)
                after = ''.join(lines)
            else:
                if kind == 'toml':
                    tomllib.loads(text)
                after = rewrite_config(text, self.mapper) if kind == 'toml' else self.mapper.text(text)
            if after != text:
                data = (b'\xef\xbb\xbf' if before.startswith(b'\xef\xbb\xbf') else b'') + after.encode('utf-8')
                edits.append({'path': path, 'relative': relative, 'kind': kind, 'before': before, 'after': data})
        return edits

    def database_edits(self):
        changes = {}
        for name in ('state_5.sqlite', 'memories_1.sqlite'):
            path = self.home / name
            if not path.exists():
                continue
            db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
            try:
                if db.execute('PRAGMA quick_check').fetchone() != ('ok',):
                    raise RuntimeError('SQLite integrity check failed')
                tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                edits = []
                if name == 'state_5.sqlite':
                    if not {'threads', 'project_roots'} <= tables:
                        raise RuntimeError('Unsupported state database schema')
                    for ident, cwd, policy in db.execute('SELECT id,cwd,sandbox_policy FROM threads'):
                        new_cwd = self.mapper.prefix(cwd)
                        new_policy = rewrite_policy(policy, self.mapper)
                        if new_cwd != cwd or new_policy != policy:
                            edits.append(('UPDATE threads SET cwd=?,sandbox_policy=? WHERE id=? AND cwd=? AND sandbox_policy=?',
                                          (new_cwd, new_policy, ident, cwd, policy)))
                    for ident, position, root in db.execute('SELECT project_id,position,path FROM project_roots'):
                        new_root = self.mapper.prefix(root)
                        if new_root != root:
                            edits.append(('UPDATE project_roots SET path=? WHERE project_id=? AND position=? AND path=?',
                                          (new_root, ident, position, root)))
                elif 'stage1_outputs' in tables:
                    for ident, raw, summary in db.execute('SELECT thread_id,raw_memory,rollout_summary FROM stage1_outputs'):
                        new_raw = self.mapper.text(raw) if raw else raw
                        new_summary = self.mapper.text(summary) if summary else summary
                        if (new_raw, new_summary) != (raw, summary):
                            edits.append(('UPDATE stage1_outputs SET raw_memory=?,rollout_summary=? WHERE thread_id=?',
                                          (new_raw, new_summary, ident)))
                if edits:
                    changes[path] = edits
            finally:
                db.close()
        return changes

    def run(self, apply=False):
        self.preflight()
        apps = self.process_check()
        if apply and apps:
            raise RuntimeError('ChatGPT/Codex is running. Fully exit desktop applications and CLI sessions, then run again.')
        files = self.text_edits()
        databases = self.database_edits()
        before_tree = inventory(self.source)
        report = {'status': 'dry-run', 'source': str(self.source), 'target': str(self.target),
                  'project_files': sum(v is not None for v in before_tree.values()),
                  'project_bytes': sum(v['bytes'] for v in before_tree.values() if v),
                  'changed_files': len(files), 'file_categories': {},
                  'database_rows': {p.name: len(rows) for p, rows in databases.items()},
                  'running_apps': apps}
        for item in files:
            kind = item['kind']
            report['file_categories'][kind] = report['file_categories'].get(kind, 0) + 1
        if not apply:
            return report
        if self.process_check():
            raise RuntimeError('ChatGPT/Codex is running; migration was not started')
        backup = self.backups / ('scraper-' + time.strftime('%Y%m%d-%H%M%S') + '-' + os.urandom(4).hex())
        backup.mkdir(parents=True, exist_ok=False)
        (backup / 'files').mkdir()
        (backup / 'project-inventory.json').write_text(json.dumps(before_tree, ensure_ascii=False), encoding='utf-8')
        for index, item in enumerate(files):
            item['backup'] = backup / 'files' / str(index)
            item['backup'].write_bytes(item['before'])
        manifest = {'source': str(self.source), 'target': str(self.target),
                    'databases': [path.name for path in databases],
                    'files': [{'relative': x['relative'], 'backup': str(x['backup'].relative_to(backup)),
                               'before_sha256': digest(x['before']), 'after_sha256': digest(x['after'])} for x in files]}
        (backup / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
        for item in files:
            if item['backup'].read_bytes() != item['before']:
                raise RuntimeError('Metadata backup verification failed before migration')
        connections = {}
        moved = False
        written = []
        committed = []
        try:
            for path in databases:
                db = sqlite3.connect(path, timeout=5)
                connections[path] = db
                db.execute('BEGIN IMMEDIATE')
                backup_db = sqlite3.connect(backup / path.name)
                source_db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
                try:
                    source_db.backup(backup_db)
                finally:
                    source_db.close()
                    backup_db.close()
                saved_db = sqlite3.connect((backup / path.name).as_uri() + '?mode=ro', uri=True)
                try:
                    if saved_db.execute('PRAGMA quick_check').fetchone() != ('ok',):
                        raise RuntimeError('Database backup verification failed before migration')
                finally:
                    saved_db.close()
                for sql, args in databases[path]:
                    if db.execute(sql, args).rowcount != 1:
                        raise RuntimeError('Database changed after preflight; no migration was committed')
            for item in files:
                if item['path'].read_bytes() != item['before']:
                    raise RuntimeError('Metadata changed after preflight; close the application and retry')
            if self.process_check():
                raise RuntimeError('An application restarted during migration')
            self.target.parent.mkdir(parents=True, exist_ok=True)
            os.rename(self.source, self.target)
            moved = True
            self.stage_hook('directory-moved')
            if inventory(self.target) != before_tree:
                raise RuntimeError('Project file hashes differ after relocation')
            for item in files:
                atomic_write(item['path'], item['after'])
                written.append(item)
            self.stage_hook('files-written')
            if self.process_check():
                raise RuntimeError('An application restarted during migration')
            for path, db in connections.items():
                db.commit()
                committed.append(path)
            self.stage_hook('databases-committed')
            for db in connections.values():
                if db.execute('PRAGMA quick_check').fetchone() != ('ok',):
                    raise RuntimeError('SQLite verification failed after commit')
            if self.database_edits() or self.text_edits():
                raise RuntimeError('Operational metadata still contains an unmigrated path')
            if self.source.exists() or not self.target.is_dir():
                raise RuntimeError('Final directory state is incorrect')
            report.update(status='completed', backup=str(backup), verified_sha256=True)
            atomic_write(backup / 'result.json', json.dumps(report, ensure_ascii=False, indent=2).encode('utf-8'))
            atomic_write(self.backups / 'last-scraper-result.json', json.dumps(report, ensure_ascii=False, indent=2).encode('utf-8'))
            return report
        except BaseException as error:
            rollback_errors = []
            for path, db in connections.items():
                try:
                    db.rollback()
                    if path in committed:
                        saved = sqlite3.connect(backup / path.name)
                        try:
                            saved.backup(db)
                        finally:
                            saved.close()
                except Exception as rollback_error:
                    rollback_errors.append('database:' + path.name + ':' + type(rollback_error).__name__)
            for item in reversed(written):
                try:
                    atomic_write(item['path'], item['before'])
                except Exception as rollback_error:
                    rollback_errors.append('text:' + item['kind'] + ':' + type(rollback_error).__name__)
            if moved:
                try:
                    if self.source.exists() or not self.target.is_dir():
                        raise RuntimeError('Directory rollback target is not safe')
                    os.rename(self.target, self.source)
                except Exception as rollback_error:
                    rollback_errors.append('directory:' + type(rollback_error).__name__)
            failure = {'status': 'rollback-incomplete' if rollback_errors else 'rolled-back',
                       'error_type': type(error).__name__, 'rollback_errors': rollback_errors, 'backup': str(backup)}
            atomic_write(backup / 'result.json', json.dumps(failure, ensure_ascii=False, indent=2).encode('utf-8'))
            if rollback_errors:
                raise RuntimeError('Migration failed and needs manual recovery. See ' + str(backup)) from error
            raise
        finally:
            for db in connections.values():
                db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', default=r'D:\001-vibecoding\scraper')
    parser.add_argument('--target', default=r'D:\project\scraper')
    parser.add_argument('--home', default=str(pathlib.Path.home() / '.codex'))
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    runner = Migrator(args.source, args.target, args.home, pathlib.Path(args.home) / 'migration-backups')
    try:
        result = runner.run(apply=args.apply)
    except Exception as error:
        print('MIGRATION NOT COMPLETED: ' + str(error))
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
