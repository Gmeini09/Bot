'use strict';
// /sptool-key: SP Tool key panel inside the XVY bot. Keys live in the SP Tool license database on the SP Tool
// bot; this talks to its XVY bridge (/api/xvy/*) with a shared secret and the Discord ID of the admin acting.
// Only you see the panel. State is kept in the component IDs: spx:<action>:<plan>:<days>:<devices>:<count>:<user|->

const EPHEMERAL = 64;
const COLOR = 0xdfe7f7; // XVY ice white (like the logo)
const PLANS = { free: 'Free', premium: 'Premium', creator: 'Creator', developer: 'Developer' };
const DURATIONS = [['1', '1 Tag'], ['3', '3 Tage'], ['7', '7 Tage'], ['14', '14 Tage'], ['30', '30 Tage'], ['60', '60 Tage'], ['90', '90 Tage'], ['180', '180 Tage'], ['365', '1 Jahr'], ['0', 'Lebenslang']];
const DEVICES = ['1', '2', '3', '5', '10'];
const COUNTS = ['1', '3', '5', '10', '25'];
const FILTERS = { open: '🟦 Offen', used: '✅ Eingelöst', revoked: '⛔ Gesperrt', all: '📋 Alle' };
const DEFAULT = { plan: 'premium', days: '30', devices: '1', count: '1', user: null };
const FOOTER = { text: 'XVY SP Tool · XV¥ Kaiserreich' };

const baseUrl = () => (process.env.SPTOOL_BRIDGE_URL || 'https://bot-production-d58c.up.railway.app').replace(/\/+$/, '');
const configured = () => (process.env.XVY_BRIDGE_SECRET || '').length >= 32;

class BridgeError extends Error {}
async function api(actor, method, path, body, { raw = false, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(`${baseUrl()}${path}`, {
      method,
      headers: { 'x-xvy-secret': process.env.XVY_BRIDGE_SECRET || '', 'x-xvy-actor': actor, ...(body && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new BridgeError(`SP-Tool-Server nicht erreichbar (${e?.name === 'TimeoutError' ? 'Zeitüberschreitung' : e?.message || e}).`);
  }
  if (raw && res.ok) return res;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new BridgeError('Verbindung zum SP-Tool-Bot abgelehnt – das Passwort (XVY_BRIDGE_SECRET) passt nicht.');
  if (res.status === 403) throw new BridgeError('Du bist kein SP Tool Admin.');
  if (res.status === 404 && path.startsWith('/api/xvy/keys/revoke')) throw new BridgeError('Diesen Key gibt es nicht, er ist schon eingelöst oder schon gesperrt. Eingelöste Lizenzen entziehst du mit /sptool-admin lizenz-entziehen beim SP-Tool-Bot.');
  if (!res.ok) throw new BridgeError(`SP-Tool-Server: ${data.message || data.error || res.status}`);
  return data;
}

const durLabel = (d) => (d == null || String(d) === '0' ? 'Lebenslang' : DURATIONS.find((x) => x[0] === String(d))?.[1] ?? `${d} Tage`);
const ts = (ms, s = 'R') => (ms ? `<t:${Math.floor(ms / 1000)}:${s}>` : '—');
const row = (...components) => ({ type: 1, components });
const btn = (custom_id, label, style = 2, extra = {}) => ({ type: 2, style, label, custom_id, ...extra });
const encode = (action, st) => ['spx', action, st.plan, st.days, st.devices, st.count, st.user || '-'].join(':');
function decode(id) {
  const [, action, plan, days, devices, count, user] = String(id).split(':');
  return {
    action,
    st: {
      plan: PLANS[plan] ? plan : DEFAULT.plan,
      days: DURATIONS.some((d) => d[0] === days) ? days : DEFAULT.days,
      devices: DEVICES.includes(devices) ? devices : DEFAULT.devices,
      count: COUNTS.includes(count) ? count : DEFAULT.count,
      user: /^\d{17,20}$/.test(user || '') ? user : null,
    },
  };
}
const appLine = (a) => (a ? `📦 \`${a.name}\`${a.version ? ` · v${a.version}` : ''} · ${(a.size / 1048576).toFixed(1)} MB · hochgeladen ${ts(a.uploadedAt)}` : '⚠️ Keine App-Datei hinterlegt – mit `/sptool-key app_datei:` hochladen, dann hängt der Bot sie an jede Key-DM.');
const errorView = (msg) => ({ embeds: [{ color: 0xe74c3c, description: `❌ ${msg}`, footer: FOOTER }], components: [row(btn(encode('home', DEFAULT), 'Zurück', 2, { emoji: { name: '↩️' } }))] });

function hubView(s, st) {
  return {
    embeds: [{
      color: COLOR,
      title: '👑 XVY SP Tool – Keys',
      description: 'Wähle Plan, Laufzeit und PCs. Optional einen User – er bekommt den Key mit der App per DM.',
      fields: [
        { name: '🟦 Offen', value: `**${s.open}**`, inline: true }, { name: '✅ Eingelöst', value: `**${s.used}**`, inline: true }, { name: '⛔ Gesperrt', value: `**${s.revoked}**`, inline: true },
        { name: 'Auswahl', value: `**${PLANS[st.plan]}** · ${durLabel(st.days)} · ${st.devices} PC${st.devices === '1' ? '' : 's'} · ${st.count} Key${st.count === '1' ? '' : 's'}${st.user ? ` · für <@${st.user}>` : ''}` },
        { name: 'App-Datei für Key-DMs', value: appLine(s.app) },
      ],
      footer: FOOTER,
    }],
    components: [
      row({ type: 3, custom_id: encode('plan', st), placeholder: 'Plan', options: Object.entries(PLANS).map(([v, l]) => ({ label: l, value: v, default: v === st.plan })) }),
      row({ type: 3, custom_id: encode('days', st), placeholder: 'Laufzeit', options: DURATIONS.map(([v, l]) => ({ label: l, value: v, default: v === st.days })) }),
      row({ type: 3, custom_id: encode('devices', st), placeholder: 'PCs (Hardware-ID)', options: DEVICES.map((v) => ({ label: `${v} PC${v === '1' ? '' : 's'}`, value: v, default: v === st.devices })) }),
      row({ type: 5, custom_id: encode('user', st), placeholder: st.user ? 'User ändern' : 'User (optional) – bekommt den Key per DM', min_values: 0, max_values: 1, ...(st.user ? { default_values: [{ id: st.user, type: 'user' }] } : {}) }),
      row(
        btn(encode('create', st), 'Key erstellen', 3, { emoji: { name: '🔑' } }),
        btn(encode('count', st), `Anzahl: ${st.count}`, 2, { emoji: { name: '🔢' } }),
        btn('spx:list:open:0', 'Keys anzeigen', 2, { emoji: { name: '📋' } }),
        btn('spx:revoke', 'Key sperren', 4, { emoji: { name: '⛔' } }),
        btn('spx:cust:0', 'Kunden', 2, { emoji: { name: '👥' } }),
      ),
    ],
  };
}

function keyState(r) {
  if (r.revoked) return r.redeemed_by ? `⛔ gesperrt · war <@${r.redeemed_by}>` : '⛔ gesperrt';
  if (r.redeemed_by) return `✅ <@${r.redeemed_by}> ${ts(r.redeemed_at)}`;
  return '🟦 offen';
}
function listView(data, filter) {
  const lines = data.rows.map((r) => `\`${r.key}\`\n${PLANS[r.plan] ?? r.plan} · ${durLabel(r.days)} · ${r.max_devices} PC${r.max_devices === 1 ? '' : 's'} · ${keyState(r)} · erstellt ${ts(r.created_at)}`);
  return {
    embeds: [{ color: COLOR, title: `📋 Keys – ${FILTERS[filter]} (${data.total})`, description: lines.join('\n\n') || 'Keine Keys.', footer: { text: `Seite ${data.page + 1}${FOOTER.text ? ` · ${FOOTER.text}` : ''}` } }],
    components: [
      row(...Object.entries(FILTERS).map(([k, l]) => btn(`spx:list:${k}:0`, l, k === filter ? 1 : 2))),
      row(
        btn(`spx:list:${filter}:${data.page - 1}`, 'Zurück', 2, { emoji: { name: '◀️' }, disabled: data.page === 0 }),
        btn(`spx:list:${filter}:${data.page + 1}`, 'Weiter', 2, { emoji: { name: '▶️' }, disabled: !data.more }),
        btn('spx:revoke', 'Key sperren', 4, { emoji: { name: '⛔' } }),
        btn(encode('home', DEFAULT), 'Panel', 2, { emoji: { name: '👑' } }),
      ),
    ],
  };
}

// ── customers (everyone with a licence; active ones have the "SP Tool Customer" role) ──
const CUST_PAGE = 12;
const STATE = { active: '✅', expired: '⏰ abgelaufen', revoked: '⛔ entzogen', banned: '🚫 gesperrt' };
async function customersView(actor, page) {
  const res = await fetch(`${baseUrl()}/api/xvy/licenses`, { headers: { 'x-xvy-secret': process.env.XVY_BRIDGE_SECRET || '' }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!res?.ok) throw new BridgeError(`Lizenzserver nicht erreichbar (${res?.status ?? 'offline'}).`);
  const all = (await res.json()).licenses || [];
  // active first, then soonest expiry first
  all.sort((a, b) => (b.active - a.active) || ((a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity)));
  const p = Math.max(0, Math.min(page, Math.ceil(all.length / CUST_PAGE) - 1));
  const rows = all.slice(p * CUST_PAGE, (p + 1) * CUST_PAGE).map((l) => {
    const key = l.viaKey ? (l.keyDays == null ? 'Key lebenslang' : `Key ${l.keyDays} Tag${l.keyDays === 1 ? '' : 'e'}`) : 'vom Admin';
    const until = l.expiresAt == null ? 'Lebenslang' : `${l.active ? 'läuft ab' : 'abgelaufen'} <t:${Math.floor(l.expiresAt / 1000)}:R>`;
    return `${l.active ? '✅' : STATE[l.state] ?? '—'} <@${l.id}> · **${PLANS[l.plan] ?? l.plan}** · ${key} · ${until}`;
  });
  const active = all.filter((l) => l.active).length;
  return {
    embeds: [{ color: COLOR, title: `👥 SP Tool Kunden – ${active} aktiv / ${all.length} gesamt`, description: rows.join('\n') || 'Noch keine Lizenzen.', footer: { text: `Seite ${p + 1} · Aktive haben die Rolle „SP Tool Customer“ · ${FOOTER.text}` } }],
    components: [row(
      btn(`spx:cust:${p - 1}`, 'Zurück', 2, { emoji: { name: '◀️' }, disabled: p === 0 }),
      btn(`spx:cust:${p + 1}`, 'Weiter', 2, { emoji: { name: '▶️' }, disabled: (p + 1) * CUST_PAGE >= all.length }),
      btn('spx:cmp', 'Abgleich mit Discord', 1, { emoji: { name: '📊' } }),
      btn(encode('home', DEFAULT), 'Panel', 2, { emoji: { name: '👑' } }),
    )],
    allowedMentions: { parse: [] },
  };
}

async function hub(actor, st) { return hubView(await api(actor, 'GET', '/api/xvy/stats'), st); }

/** The app ZIP as an attachment for DMs (null if none or too big). */
async function appAttachment(actor) {
  try {
    const res = await api(actor, 'GET', '/api/xvy/app', null, { raw: true });
    const buf = Buffer.from(await res.arrayBuffer());
    return { attachment: buf, name: decodeURIComponent(res.headers.get('x-file-name') || 'XVY_SP_Tool.zip') };
  } catch { return null; }
}

async function createAndSend(interaction, actor, st) {
  const r = await api(actor, 'POST', '/api/xvy/keys', { plan: st.plan, days: Number(st.days), devices: Number(st.devices), count: Number(st.count), user: st.user });
  let dm = '';
  if (st.user) {
    const user = await interaction.client.users.fetch(st.user).catch(() => null);
    const app = await appAttachment(actor);
    const sent = user && await user.send({
      ...(app ? { files: [app] } : {}),
      embeds: [{
        color: COLOR, title: `👑 Dein XVY SP Tool Lizenz-Key${r.keys.length > 1 ? 's' : ''}`,
        description: `\`\`\`\n${r.keys.join('\n')}\n\`\`\``,
        fields: [
          { name: 'Plan', value: PLANS[r.plan], inline: true }, { name: 'Laufzeit', value: durLabel(r.days), inline: true }, { name: 'PCs', value: String(r.devices), inline: true },
          { name: 'So aktivierst du', value: `${app ? `1. Angehängte **${app.name}** herunterladen und entpacken\n2. **SPTool.exe** starten (Windows-Warnung: „Weitere Informationen“ → „Trotzdem ausführen“)\n3.` : '1.'} **Continue with Discord** → Key eingeben. Die Lizenz wird an deine Discord-ID und deinen PC gebunden – Weitergeben funktioniert nicht.` },
        ],
        footer: FOOTER,
      }],
    }).then(() => true).catch(() => false);
    dm = sent ? `\n📨 Per DM an <@${st.user}> gesendet${app ? ` – mit ${app.name}` : ' (ohne App-Datei)'}.` : `\n⚠️ DM an <@${st.user}> ging nicht (DMs zu?) – schick ihm den Key selbst.`;
  }
  return {
    embeds: [{
      color: 0x2ecc71, title: `✅ ${r.keys.length} Key${r.keys.length > 1 ? 's' : ''} erstellt`,
      description: `\`\`\`\n${r.keys.join('\n')}\n\`\`\`${dm}`,
      fields: [{ name: 'Plan', value: PLANS[r.plan], inline: true }, { name: 'Laufzeit', value: durLabel(r.days), inline: true }, { name: 'PCs', value: String(r.devices), inline: true }],
      footer: FOOTER,
    }],
    components: [row(btn(encode('home', { ...st, user: null }), 'Weitere Keys', 1, { emoji: { name: '🔑' } }), btn('spx:list:open:0', 'Keys anzeigen', 2, { emoji: { name: '📋' } }))],
  };
}

// ── update to everyone: newest GitHub release → licence server (like "An alle verteilen" in the Windows app) ─
const REPO = process.env.SPTOOL_GITHUB_REPO || 'Gmeini09/sptool';
const ZIP_ASSET = 'XVY_SP_Tool.zip';
const gh = (url) => fetch(url, { headers: { 'user-agent': 'xvy-bot', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30_000) });

/** The "## <version>" section of CHANGELOG.md without its heading. */
function changelogSection(text, version) {
  const lines = String(text).split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## ${version}`) && !/\d/.test(l.charAt(3 + version.length)));
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
}

/** Newest published release with the app ZIP: version, notes (CHANGELOG section), asset URLs. */
async function latestRelease() {
  const r = await gh(`https://api.github.com/repos/${REPO}/releases/latest`).catch(() => null);
  if (!r?.ok) throw new BridgeError(`GitHub-Release nicht gefunden (${r?.status ?? 'offline'}).`);
  const rel = await r.json();
  const version = String(rel.tag_name || '').replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new BridgeError(`Release ${rel.tag_name} hat keine gültige Versionsnummer.`);
  const zip = (rel.assets || []).find((a) => a.name === ZIP_ASSET);
  if (!zip) throw new BridgeError(`Im Release ${rel.tag_name} fehlt ${ZIP_ASSET} – ist der GitHub-Build fertig?`);
  const sha = (rel.assets || []).find((a) => a.name === `${ZIP_ASSET}.sha256`);
  let notes = String(rel.body || '').trim();
  if (!notes) {
    const c = await gh(`https://raw.githubusercontent.com/${REPO}/${rel.tag_name}/CHANGELOG.md`).catch(() => null);
    const text = c?.ok ? await c.text() : '';
    notes = changelogSection(text, version);
  }
  return { version, tag: rel.tag_name, url: rel.html_url, notes: notes.slice(0, 1000), zipUrl: zip.browser_download_url, size: zip.size, shaUrl: sha?.browser_download_url || null };
}

async function pushView(actor) {
  const [rel, cur] = await Promise.all([latestRelease(), api(actor, 'GET', '/api/xvy/release')]);
  const newer = !cur.version || rel.version.localeCompare(cur.version, undefined, { numeric: true }) > 0;
  return {
    embeds: [{
      color: newer ? COLOR : 0x95a5a6,
      title: newer ? `🚀 Update v${rel.version} an alle verteilen?` : `✅ v${cur.version} ist schon verteilt`,
      description: newer
        ? `Gerade verteilt: **v${cur.version ?? '–'}** → neu: **v${rel.version}** (${(rel.size / 1048576).toFixed(1)} MB, [GitHub](${rel.url}))\n\nAlle Nutzer sehen das Update beim nächsten Start und entscheiden selbst. Key-DMs enthalten ab dann diese Version.`
        : `Die neueste GitHub-Version (v${rel.version}) ist bereits beim Lizenzserver. Nichts zu tun.`,
      fields: newer && rel.notes ? [{ name: 'Was ist neu?', value: rel.notes.slice(0, 1024) }] : [],
      footer: FOOTER,
    }],
    components: newer ? [row(btn(`spx:push:${rel.version}`, `v${rel.version} an alle verteilen`, 3, { emoji: { name: '🚀' } }), btn(encode('home', DEFAULT), 'Abbrechen', 2))] : [row(btn(encode('home', DEFAULT), 'Panel', 2, { emoji: { name: '👑' } }))],
  };
}

async function pushNow(actor, version) {
  const rel = await latestRelease();
  if (rel.version !== version) throw new BridgeError(`Auf GitHub ist inzwischen v${rel.version} die neueste Version – bitte nochmal öffnen.`);
  const z = await gh(rel.zipUrl).catch(() => null);
  if (!z?.ok) throw new BridgeError(`Download von GitHub fehlgeschlagen (${z?.status ?? 'offline'}).`);
  const buf = Buffer.from(await z.arrayBuffer());
  if (rel.shaUrl) {
    const want = (await (await gh(rel.shaUrl)).text()).trim().split(/\s+/)[0].toLowerCase();
    const got = require('crypto').createHash('sha256').update(buf).digest('hex');
    if (want && want !== got) throw new BridgeError('Prüfsumme der ZIP stimmt nicht – Download beschädigt, nichts verteilt.');
  }
  const res = await api(actor, 'POST', '/api/xvy/release', buf, { headers: { 'content-type': 'application/zip', 'x-sptool-version': version, 'x-sptool-notes': encodeURIComponent(rel.notes), 'x-file-name': encodeURIComponent(ZIP_ASSET) } });
  return {
    embeds: [{
      color: res.stored ? 0x2ecc71 : 0x95a5a6,
      title: res.stored ? `🚀 XVY SP Tool v${version} ist verteilt` : `ℹ️ v${res.version} war schon verteilt`,
      description: res.stored ? 'Alle Nutzer sehen das Update beim nächsten Start bzw. Login und entscheiden selbst. Key-DMs enthalten ab jetzt diese Version.' : 'Nichts geändert.',
      footer: FOOTER,
    }],
    components: [row(btn(encode('home', DEFAULT), 'Panel', 2, { emoji: { name: '👑' } }))],
  };
}

// ── handlers ────────────────────────────────────────────────────────────────
async function onCommand(interaction) {
  if (!configured()) return interaction.reply({ content: '❌ SP Tool ist im XVY-Bot noch nicht eingerichtet (XVY_BRIDGE_SECRET fehlt).', flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  const actor = interaction.user.id;
  try {
    if (interaction.options.getBoolean?.('update_verteilen')) return interaction.editReply(await pushView(actor));
    const file = interaction.options.getAttachment?.('app_datei');
    if (file) {
      if (!/\.zip$/i.test(file.name || '')) return interaction.editReply(errorView('Bitte eine .zip-Datei hochladen.'));
      if (file.size > 10 * 1024 * 1024) return interaction.editReply(errorView(`Datei zu groß (${(file.size / 1048576).toFixed(1)} MB) – Discord erlaubt max. 10 MB pro DM-Anhang.`));
      const res = await fetch(file.url);
      if (!res.ok) return interaction.editReply(errorView(`Download von Discord fehlgeschlagen (${res.status}).`));
      const meta = await api(actor, 'POST', '/api/xvy/app', Buffer.from(await res.arrayBuffer()), { headers: { 'content-type': 'application/zip', 'x-file-name': encodeURIComponent(file.name), 'x-file-version': encodeURIComponent(interaction.options.getString?.('version') || '') } });
      return interaction.editReply({ embeds: [{ color: 0x2ecc71, title: '✅ App-Datei gespeichert', description: `${appLine(meta)}\n\nAb jetzt hängt der Bot diese Datei an jede Key-DM an – auch beim SP-Tool-Bot.`, footer: FOOTER }], components: [row(btn(encode('home', DEFAULT), 'Panel', 2, { emoji: { name: '👑' } }))] });
    }
    return interaction.editReply(await hub(actor, DEFAULT));
  } catch (e) {
    if (e instanceof BridgeError) return interaction.editReply(errorView(e.message));
    throw e;
  }
}

async function onComponent(interaction) {
  const actor = interaction.user.id;
  const id = interaction.customId;
  try {
    if (id === 'spx:revoke') {
      return interaction.showModal({ custom_id: 'spx:revokem', title: 'Key sperren', components: [row({ type: 4, custom_id: 'key', label: 'Key (nur offene Keys)', style: 1, required: true, min_length: 23, max_length: 23, placeholder: 'SPT-XXXX-XXXX-XXXX-XXXX' })] });
    }
    if (id.startsWith('spx:push:')) {
      await interaction.deferUpdate();
      await interaction.editReply({ embeds: [{ color: COLOR, description: '⏳ Lade die App von GitHub und verteile sie …', footer: FOOTER }], components: [] });
      return interaction.editReply(await pushNow(actor, id.split(':')[2]));
    }
    if (id === 'spx:cmp') {
      await interaction.deferUpdate();
      const roles = require('./sptool-roles'); // lazy: sptool-roles requires this file
      let data;
      try { data = await roles.fetchLicenses(0); } catch (e) { throw new BridgeError(e.message); }
      const c = await roles.compare(interaction.guild, data);
      const lines = roles.compareLines(c);
      return interaction.editReply({
        embeds: [{ color: COLOR, title: `📊 Lizenzen ↔ ${interaction.guild.name}`, description: (lines.join('\n') || 'Noch keine Lizenzen.').slice(0, 4000), footer: { text: `Rolle „${roles.ROLE_NAME}“ wird alle 10 Min. abgeglichen · ${FOOTER.text}` } }],
        components: [row(btn('spx:cmp', 'Aktualisieren', 2, { emoji: { name: '🔄' } }), btn('spx:cust:0', 'Kunden', 2, { emoji: { name: '👥' } }), btn(encode('home', DEFAULT), 'Panel', 2, { emoji: { name: '👑' } }))],
        allowedMentions: { parse: [] },
      });
    }
    if (id.startsWith('spx:cust:')) {
      await interaction.deferUpdate();
      return interaction.editReply(await customersView(actor, Number(id.split(':')[2]) || 0));
    }
    if (id.startsWith('spx:list:')) {
      const [, , filter, page] = id.split(':');
      const f = FILTERS[filter] ? filter : 'open';
      await interaction.deferUpdate();
      return interaction.editReply(listView(await api(actor, 'GET', `/api/xvy/keys?filter=${f}&page=${Math.max(0, Number(page) || 0)}`), f));
    }
    const { action, st } = decode(id);
    if (action === 'plan' || action === 'days' || action === 'devices') st[action] = interaction.values[0];
    if (action === 'user') st.user = interaction.values[0] || null;
    if (action === 'count') st.count = COUNTS[(COUNTS.indexOf(st.count) + 1) % COUNTS.length];
    await interaction.deferUpdate();
    if (action === 'create') return interaction.editReply(await createAndSend(interaction, actor, st));
    return interaction.editReply(await hub(actor, st));
  } catch (e) {
    if (!(e instanceof BridgeError)) throw e;
    if (interaction.deferred || interaction.replied) return interaction.editReply(errorView(e.message));
    return interaction.reply({ ...errorView(e.message), flags: EPHEMERAL });
  }
}

async function onModal(interaction) {
  const actor = interaction.user.id;
  const key = interaction.fields.getTextInputValue('key').trim().toUpperCase();
  try {
    await api(actor, 'POST', '/api/xvy/keys/revoke', { key });
    return interaction.reply({ embeds: [{ color: 0xe74c3c, description: `⛔ \`${key}\` ist gesperrt und kann nicht mehr eingelöst werden.`, footer: FOOTER }], flags: EPHEMERAL });
  } catch (e) {
    if (!(e instanceof BridgeError)) throw e;
    return interaction.reply({ content: `❌ ${e.message}`, flags: EPHEMERAL });
  }
}

module.exports = { onCommand, onComponent, onModal, encode, decode, hubView, listView, api, configured, latestRelease, changelogSection };
