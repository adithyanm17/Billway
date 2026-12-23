'use strict';
// Lock screen, password recovery, and the login settings card.

const newPasswordFields = () => [
  field({ name: 'password', label: 'New password', type: 'password' }),
  field({ name: 'confirm', label: 'New password again', type: 'password' }),
];

// Submits on Enter; the button stays disabled while the request runs.
function loginForm(title, fields, buttonLabel, onSubmit, ...extra) {
  const button = h('button', { class: 'primary', type: 'submit' }, buttonLabel);
  const form = h('form', {
    class: 'card login',
    onsubmit: async (e) => {
      e.preventDefault();
      button.disabled = true;
      try { await onSubmit(values(form)); } finally { button.disabled = false; }
    },
  }, h('img', { class: 'logo', src: companyBrand.logo || 'logo.png', alt: 'Logo' }), h('h3', null, title), fields, h('div', { class: 'actions' }, h('span', null, extra), button));
  show(form);
  form.querySelector('input')?.focus();
}

const linkButton = (label, onclick) => [h('button', { type: 'button', class: 'small', onclick }, label), ' '];

function loginScreen(lock) {
  loginForm('BillWay — Log in',
    [field({ name: 'username', label: 'Username' }), field({ name: 'password', label: 'Password', type: 'password' })],
    'Log in',
    async (v) => { await api('auth.login', v); navigate(); },
    linkButton('Forgot password?', () => forgotScreen(lock)));
}

function forgotScreen(lock) {
  const done = (status) => { toast(`Password changed. Username: ${status.username}`); navigate(); };
  loginForm('Forgot password',
    [h('p', null, h('b', null, lock.question)), field({ name: 'answer', label: 'Your answer' }), newPasswordFields()],
    'Set new password',
    async (v) => done(await api('auth.resetWithAnswer', v)),
    linkButton('Back', () => loginScreen(lock)),
    lock.windows_unlock ? linkButton('Use Windows sign-in', () => windowsScreen(lock, done)) : null);
}

function windowsScreen(lock, done) {
  loginForm('Unlock with Windows',
    [h('p', { class: 'muted' }, 'Enter a new password, then confirm it is you in the Windows prompt. If the prompt does not appear in front, check the taskbar.'),
      newPasswordFields()],
    'Verify with Windows',
    async (v) => done(await api('native.resetWithWindows', v)),
    linkButton('Back', () => forgotScreen(lock)));
}

function loginCard(lock) {
  const on = lock.enabled;
  const form = h('div', { class: 'grid' },
    on ? field({ name: 'current_password', label: 'Current password', type: 'password', cls: 'wide' }) : null,
    field({ name: 'username', label: 'Username' }, lock.username),
    field({ name: 'password', label: on ? 'New password (blank = keep)' : 'Password', type: 'password' }),
    field({ name: 'confirm', label: 'Password again', type: 'password' }),
    field({ name: 'question', label: 'Hint question (asked if you forget the password)', cls: 'wide' }, lock.question),
    field({ name: 'answer', label: on ? 'Answer (blank = keep)' : 'Answer' }),
    field({ name: 'windows_unlock', label: 'Also allow unlocking with my Windows sign-in (PIN, fingerprint or password)', type: 'checkbox', cls: 'full' },
      on ? lock.windows_unlock : true));
  return h('div', { class: 'card' }, h('h3', null, 'Login and password'),
    h('p', { class: 'muted' }, on ? 'The app asks for your password when it starts.' : 'No password is set. Anyone using this computer can open the app.'),
    form,
    h('div', { class: 'actions' },
      on ? h('button', { class: 'danger', onclick: async () => {
        await api('auth.disable', values(form));
        toast('Password removed');
        navigate();
      } }, 'Remove password') : null,
      h('button', { class: 'primary', onclick: async () => {
        await api('auth.save', values(form));
        toast('Login saved');
        navigate();
      } }, on ? 'Save login' : 'Turn on password')));
}
