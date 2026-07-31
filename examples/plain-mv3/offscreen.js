chrome.runtime.onMessage.addListener((message) => {
  if (message.type !== 'CREATE_BLOB_URL' || message.target !== 'offscreen') {
    return undefined;
  }

  try {
    const blob = new Blob([message.content], { type: message.mimeType });
    const url = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    return Promise.resolve({ ok: true, url });
  } catch (error) {
    return Promise.resolve({
      ok: false,
      error: error instanceof Error ? error.message : 'Blob 创建失败。',
    });
  }
});
