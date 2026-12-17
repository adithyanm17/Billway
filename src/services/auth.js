'use strict';
// Single-user lock. The password and answer are stored only as salted scrypt hashes.
// This locks the app; it does not encrypt the database file.
const crypto = require('node:crypto');
const { fail, text } = require('./util');

const MIN_LENGTH = 4;
const MAX_TRIES = 5;
const WAIT_MS = 30000;

const hash = (secret, salt = crypto.randomBytes(16).toString('hex')) => ({
  salt, hash: crypto.scryptSync(secret, salt, 32).toString('hex'),
});
const same = (secret, stored) => crypto.timingSafeEqual(
  Buffer.from(hash(secret, stored.salt).hash, 'hex'), Buffer.from(stored.hash, 'hex'),
);
const tidy = (answer) => String(answer || '').trim().replace(/\s+/g, ' ').toLowerCase();

module.exports = (db, now = Date.now) => {
  const read = () => {
    const row = db.prepare("SELECT value FROM settings WHERE key='auth'").get();
    return row ? JSON.parse(row.value) : null;
  };
  const write = (auth) => db.prepare(`INSERT INTO settings (key,value) VALUES ('auth',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(JSON.stringify(auth));

  let unlocked = !read();
  let tries = 0;
  let blockedUntil = 0;

  // Slow down guessing of the password or the answer.
  const attempt = (ok, message) => {
    if (now() < blockedUntil) fail(`Too many wrong attempts. Wait ${Math.ceil((blockedUntil - now()) / 1000)} seconds.`);
    if (ok()) { tries = 0; return; }
    tries += 1;
    if (tries >= MAX_TRIES) { tries = 0; blockedUntil = now() + WAIT_MS; }
    fail(message);
  };

  const password = (value) => {
    if (String(value || '').length < MIN_LENGTH) fail(`Password must have at least ${MIN_LENGTH} characters`);
    return hash(String(value));
  };

  const required = () => read() || fail('No password is set');

  const resetPassword = (newPassword) => {
    const auth = required();
    write({ ...auth, password: password(newPassword) });
    unlocked = true;
    tries = 0;
    blockedUntil = 0;
    return true;
  };

  const status = () => {
    const auth = read();
    return {
      enabled: !!auth, unlocked, question: auth ? auth.question : '',
      windows_unlock: !!(auth && auth.windows_unlock),
      // The username is only shown once the app is open.
      username: auth && unlocked ? auth.username : '',
    };
  };

  return {
    isUnlocked: () => unlocked,
    resetPassword, // for the main process, after Windows has verified the user

    methods: {
      'auth.status': status,

      // Turn the lock on, or change it.
      'auth.save': (data) => {
        if (!unlocked) fail('Unlock the app first');
        const old = read();
        if (old) attempt(() => same(String(data.current_password || ''), old.password), 'Current password is wrong');
        const username = text(data.username) || fail('Username is required');
        const question = text(data.question) || fail('Hint question is required');
        const answer = tidy(data.answer);
        // Blank fields keep what is already stored.
        if (!answer && (!old || question !== old.question)) fail('Enter the answer to the hint question');
        if (data.password !== data.confirm) fail('The two passwords do not match');
        write({
          username,
          password: data.password || !old ? password(data.password) : old.password,
          question,
          answer: answer ? hash(answer) : old.answer,
          windows_unlock: !!data.windows_unlock,
        });
        return status();
      },

      'auth.disable': ({ current_password }) => {
        if (!unlocked) fail('Unlock the app first');
        const auth = required();
        attempt(() => same(String(current_password || ''), auth.password), 'Current password is wrong');
        db.prepare("DELETE FROM settings WHERE key='auth'").run();
        return status();
      },

      'auth.login': ({ username, password: given }) => {
        const auth = required();
        attempt(() => String(username || '').trim().toLowerCase() === auth.username.toLowerCase()
          && same(String(given || ''), auth.password), 'Wrong username or password');
        unlocked = true;
        return status();
      },

      'auth.lock': () => {
        if (read()) unlocked = false;
        return status();
      },

      'auth.resetWithAnswer': ({ answer, password: next, confirm }) => {
        const auth = required();
        if (next !== confirm) fail('The two passwords do not match');
        password(next); // check the new password before using up an attempt
        attempt(() => same(tidy(answer), auth.answer), 'The answer is not correct');
        resetPassword(next);
        return { ...status(), username: auth.username };
      },
    },
  };
};
