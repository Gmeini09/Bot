'use strict';
// Verify log: who got the verified role (button, RestoreCord, staff) and who lost it or left while verified.
const { embed } = require('./ui');

const NAME = '✅・verify-logs';

/** Creates the staff-only log channel next to the mod log once (or again if it was deleted). */
async function ensureChannel(guild, g, store) {
  const have = g.config.verifyLogChannelId && guild.channels.cache.get(g.config.verifyLogChannelId);
  if (have) return null;
  const mod = guild.channels.cache.get(g.config.modLogChannelId);
  const overwrites = mod?.permissionOverwrites?.cache
    ? [...mod.permissionOverwrites.cache.values()].map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny }))
    : [{ id: guild.id, deny: ['ViewChannel'] }];
  const ch = await guild.channels.create({ name: NAME, type: 0, parent: mod?.parentId ?? null, permissionOverwrites: overwrites, reason: 'Verify-Logs' });
  g.config.verifyLogChannelId = ch.id; store.save();
  return ch;
}

async function whoChanged(guild, userId, roleId) {
  await new Promise((r) => setTimeout(r, 1500)); // audit log entries arrive a moment later
  const logs = await guild.fetchAuditLogs?.({ type: 25, limit: 6 }).catch(() => null); // MEMBER_ROLE_UPDATE
  const e = logs?.entries?.find((x) => x.target?.id === userId && Date.now() - x.createdTimestamp < 30_000
    && (x.changes || []).some((c) => (c.new || []).some?.((r) => r.id === roleId)));
  return e?.executor ?? null;
}

async function send(guild, g, payload) {
  const ch = guild.channels.cache.get(g.config.verifyLogChannelId);
  if (ch) await ch.send({ ...payload, allowedMentions: { parse: [] } }).catch(() => {});
}

function count(guild, roleId) {
  const r = guild.roles.cache.get(roleId);
  return r?.members?.size ?? null;
}

async function onMemberUpdate(before, after, ctx) {
  const g = ctx.store.guild(after.guild.id);
  const roleId = g.config.memberRoleId;
  if (!roleId || !g.config.verifyLogChannelId || before.partial) return;
  const had = before.roles.cache.has(roleId), has = after.roles.cache.has(roleId);
  if (had === has) return;
  const by = await whoChanged(after.guild, after.id, roleId);
  const how = !by ? '' : by.id === after.client?.user?.id ? 'über den Verify-Button' : by.bot ? `durch **${by.username}**` : `von <@${by.id}>`;
  const n = count(after.guild, roleId);
  const created = Math.floor(after.user.createdTimestamp / 1000);
  await send(after.guild, g, { embeds: [embed(g, {
    title: has ? '✅ Verifiziert' : '⛔ Verifizierung entfernt',
    description: [
      `<@${after.id}> · ${after.user.tag ?? after.user.username} · \`${after.id}\``,
      how && (has ? `Freigeschaltet ${how}` : `Rolle entfernt ${how}`),
      has ? `Account erstellt <t:${created}:R>` : (after.joinedTimestamp ? `Auf dem Server seit <t:${Math.floor(after.joinedTimestamp / 1000)}:R>` : ''),
      n !== null ? `Verifiziert gesamt: **${n}**` : '',
    ].filter(Boolean).join('\n'),
    color: has ? 0x2ecc71 : 0xe74c3c,
    thumbnail: after.user.displayAvatarURL?.({ size: 64 }),
  })] });
}

async function onLeave(member, ctx) {
  const g = ctx.store.guild(member.guild.id);
  const roleId = g.config.memberRoleId;
  if (!roleId || !g.config.verifyLogChannelId || member.partial || !member.roles?.cache?.has(roleId)) return;
  await send(member.guild, g, { embeds: [embed(g, {
    title: '📤 Verifiziertes Mitglied hat den Server verlassen',
    description: `<@${member.id}> · ${member.user?.tag ?? member.id} · \`${member.id}\`${member.joinedTimestamp ? `\nWar dabei seit <t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : ''}`,
    color: 0x95a5a6,
  })] });
}

module.exports = { ensureChannel, onMemberUpdate, onLeave, NAME };
