(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  $('origin').textContent = location.origin;

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('notes-db', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('notes', { keyPath: 'id' });
        store.createIndex('by_updated', 'updatedAt');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function allNotes() {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('notes').objectStore('notes').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }

  async function render() {
    const notes = await allNotes();
    const list = $('notes');
    list.replaceChildren();
    if (!notes.length) {
      const item = document.createElement('li');
      item.className = 'muted';
      item.textContent = 'No notes on this origin.';
      list.append(item);
    }
    for (const note of notes) {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = note.title;
      const body = document.createElement('div');
      body.textContent = note.body;
      item.append(title, body);
      list.append(item);
    }
    $('session').textContent = localStorage.getItem('notes.user')
      ? 'Signed in as ' + localStorage.getItem('notes.user')
      : 'Signed out.';
    $('state').textContent = 'State lives in cookies, localStorage, IndexedDB, Cache Storage, and OPFS on ' + location.origin + '.';
  }

  async function seed() {
    localStorage.setItem('notes.user', 'Mara Santos');
    localStorage.setItem('notes.ui.sidebar', 'open');
    localStorage.setItem('notes.ui.sort', 'updated-desc');
    localStorage.setItem('notes.draft.title', 'Release checklist');
    localStorage.setItem('notes.api.baseUrl', location.origin);
    sessionStorage.setItem('notes.tab.filter', 'pinned');
    document.cookie = 'session_id=demo-session-value; path=/; SameSite=Lax';
    document.cookie = 'theme=light; path=/; SameSite=Lax';
    document.cookie = 'last_open_note=note-002; path=/; SameSite=Lax';
    const db = await openDb();
    try {
      const tx = db.transaction('notes', 'readwrite');
      const store = tx.objectStore('notes');
      store.clear();
      store.put({ id: 'note-001', title: 'Port move test', body: 'State should survive a new port.', pinned: true, tags: ['demo', 'origin'], updatedAt: '2026-12-16T20:58:00+08:00' });
      store.put({ id: 'note-002', title: 'Attachment check', body: 'The receipt photo lives in OPFS.', pinned: true, tags: ['demo', 'files'], updatedAt: '2026-12-16T21:00:00+08:00' });
      store.put({ id: 'note-003', title: 'Diff target', body: 'Edit only this note after the move.', pinned: false, tags: ['demo'], updatedAt: '2026-12-16T21:01:00+08:00' });
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    } finally { db.close(); }
    const cache = await caches.open('notes-shell-v1');
    await cache.put('/demo-cached.txt', new Response('cached note export', { headers: { 'Content-Type': 'text/plain' } }));
    const root = await navigator.storage.getDirectory();
    const attachments = await root.getDirectoryHandle('attachments', { create: true });
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII='), (c) => c.charCodeAt(0));
    const receipt = await attachments.getFileHandle('receipt.png', { create: true });
    let writable = await receipt.createWritable();
    await writable.write(png);
    await writable.close();
    const exportsDir = await root.getDirectoryHandle('exports', { create: true });
    const backup = await exportsDir.getFileHandle('notes-backup.json', { create: true });
    writable = await backup.createWritable();
    await writable.write(JSON.stringify({ notes: 3 }));
    await writable.close();
    if ('serviceWorker' in navigator) {
      try { await navigator.serviceWorker.register('sw.js'); } catch { /* demo still works */ }
    }
    await render();
  }

  async function wipe() {
    localStorage.clear();
    sessionStorage.clear();
    for (const name of ['session_id', 'theme', 'last_open_note']) {
      document.cookie = name + '=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    }
    await new Promise((resolve) => {
      const request = indexedDB.deleteDatabase('notes-db');
      request.onsuccess = resolve;
      request.onerror = resolve;
      request.onblocked = resolve;
    });
    for (const name of await caches.keys()) await caches.delete(name);
    const root = await navigator.storage.getDirectory();
    for await (const name of root.keys()) await root.removeEntry(name, { recursive: true });
    await render();
  }

  $('seed').addEventListener('click', seed);
  $('wipe').addEventListener('click', wipe);
  $('add').addEventListener('click', async () => {
    const text = $('newNote').value.trim();
    if (!text) return;
    const db = await openDb();
    try {
      const tx = db.transaction('notes', 'readwrite');
      tx.objectStore('notes').put({
        id: 'note-' + Date.now(),
        title: text,
        body: '',
        pinned: false,
        tags: [],
        updatedAt: new Date().toISOString(),
      });
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    } finally { db.close(); }
    $('newNote').value = '';
    await render();
  });

  render();
})();
