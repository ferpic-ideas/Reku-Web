import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

test('default sender is info@reku.io for both email providers', () => {
  const env = { ...process.env };
  for (const key of ['EMAIL_FROM', 'SES_FROM_EMAIL', 'RESEND_FROM_EMAIL']) delete env[key];
  const config = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    import {config} from './src/config.mjs';
    console.log(JSON.stringify([config.emailFromEmail, config.sesFromEmail, config.resendFromEmail]));
  `], { cwd: new URL('..', import.meta.url), env, encoding: 'utf8' }));
  assert.deepEqual(config, Array(3).fill('Reku <info@reku.io>'));
});

test('Resend uses central sender for all email types without changing recipient or reply-to', async () => {
  const source = await readFile(new URL('../src/email.mjs', import.meta.url), 'utf8');
  let payload;
  const context = {
    config: { resendApiKey: 'synthetic', resendFromEmail: 'Reku <info@reku.io>', resendReplyToEmail: 'hola@reku.io' },
    parseJson: JSON.parse,
    fetch: async (_url, options) => {
      payload = JSON.parse(options.body);
      return { ok: true, text: async () => JSON.stringify({ id: 'test-message' }) };
    },
  };
  const handler = source.match(/const sendResendEmail = [\s\S]*?\n};/)[0];
  vm.runInNewContext(`${handler}\nglobalThis.send = sendResendEmail;`, context);
  await context.send({ to: 'patient@example.test', subject: 'Test', text: 'Test', html: '<p>Test</p>' });
  assert.equal(payload.from, 'Reku <info@reku.io>');
  assert.deepEqual(payload.to, ['patient@example.test']);
  assert.deepEqual(payload.reply_to, ['hola@reku.io']);
});
