'use strict';
// /roleall: give a role to every member (or take it away) – with a confirmation, live progress and a stop button.
const { embed, button, row, ok, fail, BTN } = require('./ui');

const ADMIN = 1n << 3n;
// rights that must never go to everyone by accident: admin, manage server/roles/channels, ban, kick, timeout, manage messages, mention everyone
const DANGEROUS = ADMIN | (1n << 5n) | (1n << 28n) | (1n << 4n) | (1n << 2n) | (1n << 1n) | (1n << 40n) | (1n << 13n) | (1n << 17n);
const WHO = { alle: 'alle', menschen: 'Menschen', bots: 'Bots' };
const pending = new Map(); // nonce → { guildId, roleId, mode, who, userId, at }
const running = new Map(); // guildId → job

const bits = (role) => BigInt(role.permissions?.bitfield ?? role.permissions ?? 0n);
const pick = (who) => (m) => (who === 'bots' ? m.user?.bot : who === 'menschen' ? !m.user?.bot : true);
/** Members that still need the change. */
const targets = (guild, role, mode, who) => [...guild.members.cache.values()].filter(pick(who)).filter((m) => (mode === 'entfernen' ? m.roles.cache.has(role.id) : !m.roles.cache.has(role.id)));

function problem(guild, member, role) {
  if (role.id === guild.id) return '@everyone haben sowieso alle.';
  if (role.managed) return 'Diese Rolle gehört zu einem Bot oder zu Server-Boosts und kann nicht vergeben werden.';
  const top = guild.members.me?.roles?.highest?.position ?? 0;
  if (role.position >= top) return `${role} steht über der Rolle des Bots – zieh die Bot-Rolle in den Servereinstellungen nach oben.`;
  if (guild.ownerId !== member.id && role.position >= (member.roles?.highest?.position ?? 0)) return `${role} steht über deiner höchsten Rolle.`;
  return null;
}

async function onCommand(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const { guild, member } = interaction;
  if (guild.ownerId !== member.id && !member.permissions?.has?.(ADMIN)) return interaction.reply(fail(g, 'Nur der Server-Owner oder Admins.'));
  if (running.has(guild.id)) {
    const j = running.get(guild.id);
    return interaction.reply({ ...fail(g, `Es läuft schon eine Vergabe (<@&${j.roleId}>: ${j.done}/${j.total}).`), components: [row(button('roleall:stop', 'Stoppen', BTN.danger, '⏹️'))] });
  }
  const role = interaction.options.getRole('rolle', true);
  const mode = interaction.options.getString('aktion') || 'geben';
  const who = interaction.options.getString('wer') || 'menschen';
  const why = problem(guild, member, role);
  if (why) return interaction.reply(fail(g, why));
  await interaction.deferReply({ flags: 64 });
  await guild.members.fetch().catch(() => {});
  const list = targets(guild, role, mode, who);
  if (!list.length) return interaction.editReply(ok(g, mode === 'entfernen' ? `Niemand (${WHO[who]}) hat ${role}.` : `Alle (${WHO[who]}) haben ${role} schon.`));
  const nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  pending.set(nonce, { guildId: guild.id, roleId: role.id, mode, who, userId: member.id, at: Date.now() });
  const danger = (bits(role) & DANGEROUS) !== 0n && mode !== 'entfernen';
  return interaction.editReply({
    embeds: [embed(g, {
      title: mode === 'entfernen' ? '➖ Rolle allen wegnehmen?' : '➕ Rolle an alle vergeben?',
      description: `${role} wird **${list.length}** ${WHO[who] === 'alle' ? 'Mitgliedern' : WHO[who]} ${mode === 'entfernen' ? 'weggenommen' : 'gegeben'}.${danger ? '\n\n⚠️ **Achtung:** Diese Rolle hat Moderations- oder Admin-Rechte – dann hat sie wirklich jeder.' : ''}\n\nDas dauert etwa ${Math.max(1, Math.ceil(list.length / 60))} Min. (Discord-Limit).`,
      color: danger ? 0xe74c3c : undefined, timestamp: false,
    })],
    components: [row(button(`roleall:go:${nonce}`, 'Starten', danger ? BTN.danger : BTN.success, '✅'), button(`roleall:cancel:${nonce}`, 'Abbrechen', BTN.secondary))],
  });
}

const bar = (done, total) => { const n = total ? Math.round((done / total) * 20) : 20; return `\`${'█'.repeat(n)}${'░'.repeat(20 - n)}\` ${done}/${total}`; };

async function run(job, ctx, onProgress) {
  const { guild, role, mode, list } = job;
  let lastEdit = 0;
  for (const m of list) {
    if (job.stopped) break;
    const p = mode === 'entfernen' ? m.roles.remove(role, `/roleall von ${job.by}`) : m.roles.add(role, `/roleall von ${job.by}`);
    await p.then(() => { job.ok++; }).catch(() => { job.failed++; });
    job.done++;
    if (Date.now() - lastEdit > 5000) { lastEdit = Date.now(); await onProgress(job).catch(() => {}); }
  }
  running.delete(guild.id);
  await onProgress(job, true).catch(() => {});
  await ctx.log(guild, {
    title: mode === 'entfernen' ? '➖ /roleall – Rolle entfernt' : '➕ /roleall – Rolle vergeben',
    description: `${role} ${mode === 'entfernen' ? 'weggenommen' : 'gegeben'}: **${job.ok}**${job.failed ? ` · fehlgeschlagen: ${job.failed}` : ''}${job.stopped ? ' · ⏹️ gestoppt' : ''}\n**Von:** <@${job.byId}>`,
    color: 0x5865f2,
  });
  return job;
}

async function onButton(interaction, ctx) {
  const g = ctx.store.guild(interaction.guildId);
  const [, action, nonce] = interaction.customId.split(':');
  if (action === 'stop') {
    const j = running.get(interaction.guildId);
    if (!j) return interaction.reply(fail(g, 'Es läuft gerade keine Vergabe.'));
    if (interaction.guild.ownerId !== interaction.user.id && !interaction.member.permissions?.has?.(ADMIN)) return interaction.reply(fail(g, 'Nur der Server-Owner oder Admins.'));
    j.stopped = true;
    return interaction.reply(ok(g, 'Wird gestoppt …'));
  }
  const p = pending.get(nonce);
  if (!p || p.userId !== interaction.user.id) return interaction.reply(fail(g, 'Diese Anfrage ist abgelaufen – starte `/roleall` neu.'));
  pending.delete(nonce);
  if (action === 'cancel') return interaction.update({ embeds: [embed(g, { description: 'Abgebrochen.', timestamp: false })], components: [] });
  const guild = interaction.guild;
  const role = guild.roles.cache.get(p.roleId);
  if (!role) return interaction.update({ embeds: [embed(g, { description: '❌ Die Rolle gibt es nicht mehr.', timestamp: false })], components: [] });
  if (running.has(guild.id)) return interaction.reply(fail(g, 'Es läuft schon eine Vergabe.'));
  const list = targets(guild, role, p.mode, p.who);
  const job = { guild, role, roleId: role.id, mode: p.mode, list, total: list.length, done: 0, ok: 0, failed: 0, stopped: false, by: interaction.user.tag ?? interaction.user.username, byId: interaction.user.id };
  running.set(guild.id, job);
  await interaction.update({ embeds: [embed(g, { description: `⏳ Läuft – den Fortschritt siehst du hier im Kanal.`, timestamp: false })], components: [] });
  const view = (j, end) => ({
    embeds: [embed(g, {
      title: end ? (j.stopped ? '⏹️ /roleall gestoppt' : '✅ /roleall fertig') : '⏳ /roleall läuft …',
      description: `${role} ${j.mode === 'entfernen' ? 'entfernen' : 'vergeben'}\n${bar(j.done, j.total)}${j.failed ? `\n⚠️ Fehlgeschlagen: ${j.failed}` : ''}`,
      color: end ? (j.stopped ? 0x95a5a6 : 0x2ecc71) : 0x5865f2,
    })],
    components: end ? [] : [row(button('roleall:stop', 'Stoppen', BTN.danger, '⏹️'))],
    allowedMentions: { parse: [] },
  });
  const msg = await interaction.channel.send(view(job)).catch(() => null);
  const progress = async (j, end) => { if (msg) await msg.edit(view(j, end)); };
  run(job, ctx, progress).catch((e) => { running.delete(guild.id); console.error('❌ /roleall:', e); });
  return job;
}

module.exports = { onCommand, onButton, run, targets, problem, running, pending };
