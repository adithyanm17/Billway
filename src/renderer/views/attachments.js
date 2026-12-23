'use strict';
// A list of up to 5 files with view, download, replace and remove. Used by parts, sales orders and purchase orders.

const MAX_FILES = 5;
const IMAGE_LIMIT = 1024 * 1024;

const readDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = reject;
  reader.readAsDataURL(file);
});
const dataBytes = (url) => Math.floor((url.length - url.indexOf(',') - 1) * 0.75);

// Pictures over 1 MB are scaled down and saved as JPEG.
async function compressImage(file) {
  const bitmap = await createImageBitmap(file);
  let edge = Math.min(2000, Math.max(bitmap.width, bitmap.height));
  while (edge >= 200) {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    const canvas = h('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff'; // transparent areas would turn black in JPEG
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.7, 0.55]) {
      const url = canvas.toDataURL('image/jpeg', quality);
      if (dataBytes(url) <= IMAGE_LIMIT) return url;
    }
    edge = Math.floor(edge * 0.75);
  }
  throw new Error('Could not compress the picture');
}

async function prepareFile(file) {
  if (/^image\//.test(file.type) && file.size > IMAGE_LIMIT) {
    const url = await compressImage(file);
    return { name: file.name.replace(/\.\w+$/, '') + '.jpg', size: dataBytes(url), data: url.slice(url.indexOf(',') + 1) };
  }
  if (file.size > 10 * IMAGE_LIMIT) throw new Error(`${file.name} is larger than 10 MB`);
  const url = await readDataUrl(file);
  return { name: file.name, size: file.size, data: url.slice(url.indexOf(',') + 1) };
}

async function viewAttachment(file) {
  if (file.view === 'html') { await preview({ kind: 'attachment', id: file.id }); return; }
  if (file.view === 'external'
    && !(await confirmAction(`${file.name} is an older Word or Excel file. Open it in that program to view and print it?`, 'Open'))) return;
  await api('native.attachmentOpen', { id: file.id });
}

// owner: {part_id} or {doc_id}. null for a record not saved yet: files are held until flush().
async function attachmentPanel({ title, owner }) {
  let target = owner;
  let waiting = [];
  let saved = target ? await api('attachments.list', target) : [];
  const list = h('div');
  const accept = '.png,.jpg,.jpeg,.webp,.pdf,.doc,.docx,.xls,.xlsx,.csv';
  const input = h('input', { type: 'file', multiple: true, 'aria-label': title, accept });
  const read = async (file) => {
    try {
      return await prepareFile(file);
    } catch (e) { toast(e.message || `Could not read ${file.name}`, 'error'); return null; }
  };

  const reload = async () => { saved = await api('attachments.list', target); draw(); };
  const small = (label, onclick, cls = 'small') => h('button', { type: 'button', class: cls, onclick }, label);
  const draw = () => {
    const rows = [
      ...saved.map((f) => ({ ...f, actions: [
        small('View / Print', () => viewAttachment(f)), ' ',
        small('Download', async () => { const out = await api('native.attachmentSave', { id: f.id }); if (out) toast(`Saved ${out}`); }), ' ',
        replaceButton(`Replace ${f.name}`, accept, async (file) => {
          const ready = await read(file);
          if (!ready) return;
          await api('attachments.replace', { id: f.id, name: ready.name, data: ready.data });
          await reload();
          toast(`${ready.name} saved in place of ${f.name}`);
        }), ' ',
        small('Remove', async () => {
          if (!(await confirmAction(`Remove ${f.name}?`, 'Remove'))) return;
          await api('attachments.remove', { id: f.id });
          await reload();
        }, 'small danger')] })),
      ...waiting.map((f, i) => ({ ...f, actions: [h('span', { class: 'muted' }, 'Added when you save '),
        replaceButton(`Replace ${f.name}`, accept, async (file) => {
          const ready = await read(file);
          if (ready) { waiting[i] = ready; draw(); }
        }), ' ',
        small('Remove', () => { waiting.splice(i, 1); draw(); }, 'small danger')] })),
    ];
    list.replaceChildren(rows.length ? table([['File', 'name'], ['Size', (f) => `${Math.ceil(f.size / 1024)} KB`, 'n'], ['', 'actions', 'n']], rows)
      : h('p', { class: 'muted' }, 'No files yet.'));
    input.disabled = rows.length >= MAX_FILES;
  };

  input.addEventListener('change', async () => {
    for (const file of input.files) {
      if (saved.length + waiting.length >= MAX_FILES) { toast(`No more than ${MAX_FILES} files can be attached here`, 'error'); break; }
      const ready = await read(file);
      if (!ready) continue;
      if (target) {
        await api('attachments.add', { ...target, name: ready.name, data: ready.data });
        await reload();
      } else {
        waiting.push(ready);
        draw();
      }
    }
    input.value = '';
  });
  draw();

  return {
    element: h('div', { class: 'card full attachments' }, h('h3', null, `${title} (up to ${MAX_FILES} files)`),
      h('p', { class: 'muted' }, 'Photos, PDF, Word or Excel. Pictures over 1 MB are compressed; other files up to 10 MB.'), input, list),
    // Send the held files once the record has an id.
    flush: async (newOwner) => {
      target = newOwner;
      const queue = waiting;
      waiting = [];
      for (const f of queue) await api('attachments.add', { ...target, name: f.name, data: f.data });
    },
  };
}
