import importlib.util
import json
import os
import pathlib
import sqlite3
import tempfile
import unittest

path = pathlib.Path(__file__).with_name('migrate.py')
spec = importlib.util.spec_from_file_location('migration', path)
if path.exists():
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
else:
    migration = None


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(migration, 'Migration behavior has not been implemented')
        allowed_temp = pathlib.Path(__file__).resolve().parent / '.test-tmp'
        allowed_temp.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=allowed_temp)
        self.assertTrue(pathlib.Path(self.temp.name).resolve().is_relative_to(allowed_temp.resolve()))
        self.addCleanup(self.temp.cleanup)
        self.base = pathlib.Path(self.temp.name)
        self.source = self.base / 'old' / 'scraper'
        self.target = self.base / 'new' / 'scraper'
        self.home = self.base / 'codex'
        self.backups = self.base / 'backups'
        self.source.mkdir(parents=True)
        self.home.mkdir()
        (self.source / '.git').mkdir()
        (self.source / '.git' / 'HEAD').write_bytes(b'ref: refs/heads/main\n')
        (self.source / 'AGENTS.md').write_text('中文开发约定', encoding='utf-8')
        (self.source / 'untracked.bin').write_bytes(bytes(range(256)))
        (self.source / 'empty-dir').mkdir()
        self.old = str(self.source)
        self.new = str(self.target)
        db = sqlite3.connect(self.home / 'state_5.sqlite')
        db.executescript('CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,sandbox_policy TEXT,title TEXT);'
                         'CREATE TABLE project_roots(project_id TEXT,position INTEGER,path TEXT,PRIMARY KEY(project_id,position));')
        db.execute('INSERT INTO threads VALUES(?,?,?,?)', ('same-id', self.old, json.dumps({'file_system': {'entries': [{'path': self.old, 'access': 'write'}, {'path': 'unrelated', 'access': 'read'}]}}), 'Original title'))
        db.execute('INSERT INTO threads VALUES(?,?,?,?)', ('other', self.old + '-other', '{}', 'Other title'))
        db.execute('INSERT INTO project_roots VALUES(?,?,?)', ('same-project', 0, self.old))
        db.commit()
        db.close()
        (self.home / '.codex-global-state.json').write_text(json.dumps({'local-projects': {'same-project': {'rootPaths': [self.old]}, 'other': {'rootPaths': ['unrelated']}}}), encoding='utf-8')
        (self.home / 'config.toml').write_text("model = 'keep-model'\n[projects.'" + self.old + "']\ntrust_level = 'trusted'\n", encoding='utf-8')
        (self.home / 'memories').mkdir()
        (self.home / 'memories' / 'MEMORY.md').write_text('Working directory: ' + self.old + '\nKeep this lesson.', encoding='utf-8')
        (self.home / 'sessions').mkdir()
        self.session = self.home / 'sessions' / 'history.jsonl'
        self.human = json.dumps({'type': 'response_item', 'payload': {'type': 'message', 'role': 'user', 'content': [{'type': 'input_text', 'text': 'The project used to be at ' + self.old}]}}, ensure_ascii=False) + '\n'
        records = [
            {'type': 'session_meta', 'payload': {'id': 'same-id', 'cwd': self.old, 'runtime_workspace_roots': [self.old]}},
            {'type': 'turn_context', 'payload': {'cwd': self.old, 'permission_profile': {'file_system': {'entries': [{'path': self.old, 'access': 'write'}]}}}},
        ]
        self.session.write_text(''.join(json.dumps(x) + '\n' for x in records) + self.human, encoding='utf-8')

    def runner(self, **extra):
        return migration.Migrator(self.source, self.target, self.home, self.backups, process_check=lambda: [], **extra)

    def test_windows_path_variants_preserve_qualifiers_and_sibling_boundaries(self):
        mapper = migration.PathMap(r'D:\001-vibecoding\scraper', r'D:\project\scraper')
        for old, want in [
            (r'D:\001-vibecoding\scraper', r'D:\project\scraper'),
            (r'\\?\D:\001-vibecoding\scraper\docs', r'\\?\D:\project\scraper\docs'),
            ('d:/001-vibecoding/scraper/docs', 'D:/project/scraper/docs'),
            (r'D:\001-vibecoding\scraper-other', r'D:\001-vibecoding\scraper-other'),
        ]:
            self.assertEqual(mapper.prefix(old), want)
        text = '[projects."D:\\\\001-vibecoding\\\\scraper"]\nkey = "keep"\n'
        self.assertEqual(mapper.text(text), '[projects."D:\\\\project\\\\scraper"]\nkey = "keep"\n')

    def test_dry_run_preserves_every_original_byte_and_location(self):
        before = {p: p.read_bytes() for p in self.home.rglob('*') if p.is_file()}
        result = self.runner().run(apply=False)
        self.assertGreater(result['changed_files'], 0)
        self.assertTrue(self.source.exists())
        self.assertFalse(self.target.exists())
        for p, data in before.items():
            self.assertEqual(p.read_bytes(), data)

    def test_full_move_preserves_hidden_untracked_files_history_and_unrelated_projects(self):
        result = self.runner().run(apply=True)
        self.assertEqual(result['status'], 'completed')
        self.assertFalse(self.source.exists())
        self.assertEqual((self.target / 'untracked.bin').read_bytes(), bytes(range(256)))
        self.assertTrue((self.target / '.git' / 'HEAD').is_file())
        self.assertTrue((self.target / 'empty-dir').is_dir())
        db = sqlite3.connect(self.home / 'state_5.sqlite')
        self.addCleanup(db.close)
        rows = db.execute('SELECT id,cwd,title FROM threads ORDER BY id').fetchall()
        self.assertEqual(rows, [('other', self.old + '-other', 'Other title'), ('same-id', self.new, 'Original title')])
        self.assertEqual(db.execute('SELECT project_id,path FROM project_roots').fetchall(), [('same-project', self.new)])
        policy = json.loads(db.execute("SELECT sandbox_policy FROM threads WHERE id='same-id'").fetchone()[0])
        self.assertEqual(policy['file_system']['entries'], [{'path': self.new, 'access': 'write'}, {'path': 'unrelated', 'access': 'read'}])
        lines = self.session.read_text(encoding='utf-8').splitlines(keepends=True)
        self.assertEqual(json.loads(lines[0])['payload']['id'], 'same-id')
        self.assertEqual(json.loads(lines[0])['payload']['cwd'], self.new)
        self.assertEqual(json.loads(lines[0])['payload']['runtime_workspace_roots'], [self.new])
        self.assertEqual(json.loads(lines[1])['payload']['permission_profile']['file_system']['entries'][0]['path'], self.new)
        self.assertEqual(lines[2], self.human)
        global_state = json.loads((self.home / '.codex-global-state.json').read_text(encoding='utf-8'))
        self.assertEqual(global_state['local-projects']['same-project']['rootPaths'], [self.new])
        self.assertEqual(global_state['local-projects']['other']['rootPaths'], ['unrelated'])
        self.assertIn('keep-model', (self.home / 'config.toml').read_text(encoding='utf-8'))
        self.assertNotIn(self.old, (self.home / 'memories' / 'MEMORY.md').read_text(encoding='utf-8'))

    def test_running_process_blocks_apply_before_changes(self):
        runner = migration.Migrator(self.source, self.target, self.home, self.backups, process_check=lambda: ['Codex'])
        with self.assertRaisesRegex(RuntimeError, 'running'):
            runner.run(apply=True)
        self.assertTrue(self.source.exists())
        self.assertFalse(self.target.exists())

    def test_existing_destination_is_never_overwritten(self):
        self.target.mkdir(parents=True)
        marker = self.target / 'keep.txt'
        marker.write_text('Keep existing files', encoding='utf-8')
        with self.assertRaisesRegex(RuntimeError, 'exists'):
            self.runner().run(apply=True)
        self.assertEqual(marker.read_text(encoding='utf-8'), 'Keep existing files')
        self.assertTrue(self.source.exists())

    def test_failure_restores_original_database_metadata_and_directory(self):
        original = self.session.read_bytes()
        original_global = (self.home / '.codex-global-state.json').read_bytes()
        def interrupt(stage):
            if stage == 'files-written':
                raise RuntimeError('Injected storage failure')
        with self.assertRaisesRegex(RuntimeError, 'Injected storage failure'):
            self.runner(stage_hook=interrupt).run(apply=True)
        self.assertTrue(self.source.is_dir())
        self.assertFalse(self.target.exists())
        self.assertEqual(self.session.read_bytes(), original)
        self.assertEqual((self.home / '.codex-global-state.json').read_bytes(), original_global)
        db = sqlite3.connect(self.home / 'state_5.sqlite')
        self.addCleanup(db.close)
        self.assertEqual(db.execute("SELECT cwd FROM threads WHERE id='same-id'").fetchone()[0], self.old)

    def test_generated_environment_context_changes_but_human_text_is_preserved(self):
        text = ('<environment_context>\n<cwd>' + self.old + '</cwd>\n'
                '<filesystem><workspace_roots><root>' + self.old + '</root></workspace_roots>'
                '<permission_profile><file_system><entry><path>' + self.old + '</path></entry>'
                '</file_system></permission_profile></filesystem>\n</environment_context>')
        rec = {'type': 'response_item', 'payload': {'type': 'message', 'role': 'user', 'content': [{'type': 'input_text', 'text': text}]}}
        result = migration.rewrite_record(rec, migration.PathMap(self.old, self.new))
        self.assertEqual(result['payload']['content'][0]['text'], text.replace(self.old, self.new))

    def test_generated_agents_and_environment_bundle_updates_only_metadata(self):
        text = ('# AGENTS.md instructions for ' + self.old + '\n\n<INSTRUCTIONS>\n'
                'Historical explanation: ' + self.old + '\n</INSTRUCTIONS><environment_context>\n'
                '<cwd>' + self.old + '</cwd><filesystem><workspace_roots><root>' + self.old
                + '</root></workspace_roots></filesystem>\n</environment_context>')
        rec = {'type': 'response_item', 'payload': {'role': 'user', 'content': [{'type': 'input_text', 'text': text}]}}
        changed = migration.rewrite_record(rec, migration.PathMap(self.old, self.new))['payload']['content'][0]['text']
        self.assertIn('Historical explanation: ' + self.old, changed)
        self.assertTrue(changed.startswith('# AGENTS.md instructions for ' + self.new + '\n'))
        self.assertIn('<cwd>' + self.new + '</cwd>', changed)
        self.assertIn('<root>' + self.new + '</root>', changed)

    def test_sibling_paths_with_spaces_or_unicode_are_preserved(self):
        mapper = migration.PathMap(self.old, self.new)
        for suffix in (' archive', '中文', '-other'):
            sibling = self.old + suffix + os.sep + 'file.md'
            self.assertEqual(mapper.text('Working directory: ' + sibling + '\n'), 'Working directory: ' + sibling + '\n')

    def test_global_human_prompts_and_titles_are_preserved(self):
        path = self.home / '.codex-global-state.json'
        state = json.loads(path.read_text(encoding='utf-8'))
        state['local-projects']['same-project']['title'] = self.old
        state['electron-persisted-atom-state'] = {'prompt-history': [self.old, self.old + os.sep + 'human text']}
        path.write_text(json.dumps(state), encoding='utf-8')
        self.runner().run(apply=True)
        result = json.loads(path.read_text(encoding='utf-8'))
        self.assertEqual(result['electron-persisted-atom-state'], state['electron-persisted-atom-state'])
        self.assertEqual(result['local-projects']['same-project']['title'], self.old)
        self.assertEqual(result['local-projects']['same-project']['rootPaths'], [self.new])

    def test_human_quoted_environment_context_is_preserved(self):
        text = 'Please explain this quoted example:\n<environment_context>\n<cwd>' + self.old + '</cwd>\n</environment_context>\nEnd of question.'
        rec = {'type': 'response_item', 'payload': {'role': 'user', 'content': [{'type': 'input_text', 'text': text}]}}
        self.assertEqual(migration.rewrite_record(rec, migration.PathMap(self.old, self.new)), rec)

    def test_unicode_escaped_json_paths_are_migrated(self):
        record = {'type': 'session_meta', 'payload': {'cwd': self.old}}
        line = json.dumps(record).replace('scraper', r'\u0073craper') + '\n'
        self.session.write_text(line, encoding='utf-8')
        db = sqlite3.connect(self.home / 'state_5.sqlite')
        policy = json.dumps({'path': self.old}).replace('scraper', r'\u0073craper')
        db.execute("UPDATE threads SET sandbox_policy=? WHERE id='same-id'", (policy,))
        db.commit()
        db.close()
        self.runner().run(apply=True)
        self.assertEqual(json.loads(self.session.read_text(encoding='utf-8'))['payload']['cwd'], self.new)
        db = sqlite3.connect(self.home / 'state_5.sqlite')
        self.addCleanup(db.close)
        self.assertEqual(json.loads(db.execute("SELECT sandbox_policy FROM threads WHERE id='same-id'").fetchone()[0])['path'], self.new)

    def test_malformed_unrelated_jsonl_stops_preflight(self):
        self.session.write_text('{incomplete unrelated record\n', encoding='utf-8')
        with self.assertRaises(json.JSONDecodeError):
            self.runner().run(apply=True)
        self.assertTrue(self.source.is_dir())

    def test_target_ancestor_link_is_rejected(self):
        outside = self.base / 'outside'
        outside.mkdir()
        try:
            os.symlink(outside, self.target.parent, target_is_directory=True)
        except OSError as error:
            self.skipTest('Symlink creation unavailable: ' + str(error.winerror))
        with self.assertRaisesRegex(RuntimeError, '[Rr]eparse|[Ss]ymbolic'):
            self.runner().run(apply=True)
        self.assertTrue(self.source.is_dir())

    def test_database_link_is_rejected(self):
        path = self.home / 'state_5.sqlite'
        saved = self.home / 'saved.sqlite'
        path.rename(saved)
        try:
            os.symlink(saved, path)
        except OSError as error:
            self.skipTest('Symlink creation unavailable: ' + str(error.winerror))
        with self.assertRaisesRegex(RuntimeError, '[Rr]eparse|[Ss]ymbolic'):
            self.runner().run(apply=True)
        self.assertTrue(self.source.is_dir())

    def test_failure_after_database_commit_restores_backup(self):
        def interrupt(stage):
            if stage == 'databases-committed':
                raise RuntimeError('Injected verification failure')
        with self.assertRaisesRegex(RuntimeError, 'Injected verification failure'):
            self.runner(stage_hook=interrupt).run(apply=True)
        db = sqlite3.connect(self.home / 'state_5.sqlite')
        self.addCleanup(db.close)
        self.assertEqual(db.execute("SELECT cwd FROM threads WHERE id='same-id'").fetchone()[0], self.old)
        self.assertTrue(self.source.is_dir())
        self.assertFalse(self.target.exists())

    def test_malformed_metadata_stops_before_moving_anything(self):
        (self.home / '.codex-global-state.json').write_text('{incomplete', encoding='utf-8')
        with self.assertRaises(json.JSONDecodeError):
            self.runner().run(apply=True)
        self.assertTrue(self.source.is_dir())
        self.assertFalse(self.target.exists())


if __name__ == '__main__':
    unittest.main()
