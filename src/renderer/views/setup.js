'use strict';
// First-run steps: restore a backup, or enter company details and optionally a password.

async function restoreBackup() {
  if (!(await api('native.restore'))) return false;
  toast('Backup imported');
  // The imported data may have its own password, so go through the start-up checks again.
  if (location.hash && location.hash !== '#dashboard') location.hash = 'dashboard';
  else navigate();
  return true;
}

function wizard(step, title, ...content) {
  show(h('div', { class: 'card wizard' }, h('img', { class: 'logo', src: companyBrand.logo || 'logo.png', alt: 'Logo' }),
    h('p', { class: 'muted step' }, step), h('h3', null, title), content));
}

// Choosing where everything is kept: at first opening, once for existing data, and from Settings.
// Returns false if nothing was changed.
async function changeDataFolder() {
  const found = await api('native.pickDataFolder');
  if (!found) return false;
  if (found.same) { toast('The data is already in that folder'); return false; }
  const question = found.hasData
    ? `${found.folder} already holds BillWay data. Open that data? The data in use now stays where it is.`
    : `Keep the data in ${found.folder}? Everything is copied there, with all files and pictures.`;
  if (!(await confirmAction(question, found.hasData ? 'Open that data' : 'Move there'))) return false;
  const { folder, kept } = await api('native.useDataFolder', { useExisting: found.hasData });
  toast(found.hasData ? `Now using the data in ${folder}` : `Data moved to ${folder}. A copy of the old file is at ${kept}`);
  return true;
}

async function locationStep(next) {
  const { folder } = await api('native.dataLocation');
  wizard('Where your data is saved', 'Choose a folder for your data',
    h('p', null, 'Documents, accounts, attached files, photos and logos are all saved in this folder:'),
    h('p', null, h('b', null, folder)),
    h('p', { class: 'muted' }, 'Pick a folder on this computer. Network and cloud-synced folders (OneDrive, Google Drive) can damage the data.'),
    h('div', { class: 'choice' },
      h('button', { class: 'primary', onclick: async () => { await api('native.useDataFolder', { keep: true }); next(); } }, 'Keep this folder'),
      h('button', { onclick: async () => { if (await changeDataFolder()) navigate(); } }, 'Choose another folder')));
}

function setupScreen() {
  wizard('Welcome to BillWay', 'Do you have a backup from BillWay?',
    h('div', { class: 'choice' },
      h('button', { class: 'primary', onclick: restoreBackup }, 'Yes, upload backup'),
      h('button', { onclick: setupCompany }, 'No, start fresh')));
}

function setupCompany() {
  const fields = [['name', 'Company Name *', 'wide'], ['gstin', 'GSTIN'], ['address', 'Address', 'full', 'textarea'],
    ['city', 'City'], ['state', 'State'], ['state_code', 'State Code (GST, e.g. 33)'], ['pincode', 'PIN Code'],
    ['phone', 'Phone'], ['email', 'Email']];
  const form = h('div', { class: 'grid' }, fields.map(([name, label, cls, type]) => field({ name, label, cls, type })));
  wizard('Step 1 of 2', 'Company details', form,
    h('p', { class: 'muted' }, 'Logo, seal, signature, bank details and terms can be added later in Settings.'),
    h('div', { class: 'actions' }, h('button', { onclick: setupScreen }, 'Back'),
      h('button', { class: 'primary', onclick: async () => { await api('settings.saveCompany', values(form)); setupPassword(); } }, 'Continue')));
}

async function finishSetup() {
  await api('setup.finish');
  if (location.hash && location.hash !== '#dashboard') location.hash = 'dashboard';
  else navigate();
}

function setupPassword() {
  wizard('Step 2 of 2', 'Do you want to set a password?',
    h('div', { class: 'choice' },
      h('button', { class: 'primary', onclick: setupPasswordForm }, 'Yes, set password'),
      h('button', { onclick: finishSetup }, 'No, skip')));
}

function setupPasswordForm() {
  const form = h('div', { class: 'grid' },
    field({ name: 'username', label: 'Username', cls: 'wide' }),
    field({ name: 'password', label: 'Password', type: 'password' }),
    field({ name: 'confirm', label: 'Password again', type: 'password' }),
    field({ name: 'question', label: 'Hint question (asked if you forget the password)', cls: 'wide' }),
    field({ name: 'answer', label: 'Answer', cls: 'wide' }),
    field({ name: 'windows_unlock', label: 'Also allow unlocking with my Windows sign-in', type: 'checkbox', cls: 'full' }, true));
  wizard('Step 2 of 2', 'Set a password', form,
    h('div', { class: 'actions' }, h('button', { onclick: setupPassword }, 'Back'),
      h('button', { class: 'primary', onclick: async () => { await api('auth.save', values(form)); await finishSetup(); } }, 'Finish')));
}
