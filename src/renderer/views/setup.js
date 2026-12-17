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
  show(h('div', { class: 'card wizard' }, h('img', { class: 'logo', src: 'logo.png', alt: 'BillWay' }),
    h('p', { class: 'muted step' }, step), h('h3', null, title), content));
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
