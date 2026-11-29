import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidaturaClientArgs } from './server.ts';

const prompt = '/colloquio 0123456789abcdef';
const hubMcpUrl = 'https://hub.example.test/mcp';

void test('Claude launcher preserves default approval, Hub-only MCP and every denied mutation', () => {
  const denied = [
    'mcp__hub__settings_save',
    'mcp__hub__settings_saveCore',
    'mcp__hub__settings_restore',
    'mcp__hub__lavoro_importSave',
    'mcp__hub__lavoro_edit',
    'mcp__hub__lavoro_setApplication',
    'mcp__hub__lavoro_deleteApplication',
    'mcp__hub__lavoro_importApplications',
    'mcp__hub__lavoro_setFlag',
    'mcp__hub__lavoro_purge',
    'mcp__hub__lavoro_addNearMiss',
    'mcp__hub__lavoro_raccogli',
    'mcp__hub__lavoro_prova',
    'mcp__hub__lavoro_annulla',
    'mcp__hub__lavoro_requestOpinion',
    'mcp__hub__lavoro_pareriMancanti',
    'mcp__hub__lavoro_rules_create',
    'mcp__hub__lavoro_rules_update',
    'mcp__hub__lavoro_rules_delete',
    'mcp__hub__lavoro_rules_setEnabled',
    'mcp__hub__lavoro_rules_include',
    'mcp__hub__lavoro_links_add',
    'mcp__hub__lavoro_links_remove',
    'mcp__hub__lavoro_addInterview',
    'mcp__hub__lavoro_updateInterview',
    'mcp__hub__lavoro_deleteInterview',
    'mcp__hub__notes_add',
    'mcp__hub__notes_edit',
    'mcp__hub__notes_remove',
    'mcp__hub__notes_restore',
    'mcp__hub__agents_create',
    'mcp__hub__agents_revoke',
    'mcp__hub__devices_revoke',
    'mcp__hub__pairing_createCode',
    'mcp__hub__pairing_redeem',
    'mcp__hub__confirmations_confirm',
    'mcp__hub__confirmations_deny',
    'mcp__hub__backup_run',
    'mcp__hub__layout_save',
    'mcp__hub__layout_reset',
    'mcp__hub__theme_save',
    'mcp__hub__theme_rename',
    'mcp__hub__theme_delete',
    'mcp__hub__system_monitor_toggle',
    'mcp__hub__system_toggleWorkspace',
    'mcp__hub__system_lock',
    'mcp__hub__system_suspend',
    'mcp__hub__system_reboot',
    'mcp__hub__system_powerOff',
  ];
  assert.deepEqual(candidaturaClientArgs('claude', prompt, hubMcpUrl), [
    'claude',
    '--permission-mode',
    'default',
    '--strict-mcp-config',
    '--mcp-config',
    JSON.stringify({ mcpServers: { hub: { type: 'http', url: hubMcpUrl } } }),
    '--disallowedTools',
    denied.join(','),
    '--',
    prompt,
  ]);
});

void test('Codex launcher preserves sandbox and approval without extra search or bypass flags', () => {
  assert.deepEqual(candidaturaClientArgs('codex', prompt, hubMcpUrl), [
    'codex',
    '--sandbox',
    'workspace-write',
    '--ask-for-approval',
    'on-request',
    '-c',
    'mcp_servers={hub={url="https://hub.example.test/mcp"}}',
    '--',
    prompt,
  ]);
});
