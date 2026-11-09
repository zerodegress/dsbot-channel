import { REGISTRY_SERVICE } from '@dsbot-channel/core/adapter-registry.js'
import type { AdapterFactory, AdapterMount, AdapterRegistry } from '@dsbot-channel/core/adapter-registry.js'
import { ConfigError } from '@dsbot-channel/core/config.js'
import { P2PAdapter } from './adapter.js'
import type { P2PAdapterConfig, P2PPeerConfig } from './adapter.js'

const FIELDS = new Set([
  'peers',
  'listen',
  'dedupe',
  'inflightTtlMs',
  'sentAtWindowMs',
  'maxBodyBytes',
  'waitMs',
])

function refuse(message: string, field?: string): never {
  throw new ConfigError(message, field === undefined ? ['adapters', 'transport'] : ['adapters', 'transport', field])
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) refuse(`transport.${field} must be an object`, field)
  return value as Record<string, unknown>
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) refuse(`transport.${field} must be a non-empty string`, field)
  return value
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) refuse(`transport.${field} must be a non-empty string`, field)
  return value
}

function optionalPort(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    refuse(`transport.${field} must be a whole port number of at least 0`, field)
  }
  return value
}

function optionalWhole(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    refuse(`transport.${field} must be a whole number of at least 1`, field)
  }
  return value
}

function parsePeers(value: unknown): P2PPeerConfig[] {
  if (Array.isArray(value)) {
    if (value.length === 0) refuse('transport.peers must list at least one peer', 'peers')
    const peers = value.map((entry, index) => {
      const peer = record(entry, `peers[${index}]`)
      if (peer.instance === undefined && peer.secret === undefined) {
        refuse(
          `transport.peers mixes the list form and the mapping form: peers[${index}] is neither a peer nor a mapping`,
          'peers',
        )
      }
      return {
        instance: requiredText(peer.instance, `peers[${index}].instance`),
        secret: requiredText(peer.secret, `peers[${index}].secret`),
        ...(optionalText(peer.url, `peers[${index}].url`) === undefined ? {} : { url: peer.url as string }),
        ...(optionalText(peer.host, `peers[${index}].host`) === undefined ? {} : { host: peer.host as string }),
        ...(optionalText(peer.botName, `peers[${index}].botName`) === undefined
          ? {}
          : { botName: peer.botName as string }),
      }
    })
    const references = new Map<string, Set<string>>()
    for (const [index, peer] of peers.entries()) {
      const seen = references.get(peer.instance) ?? new Set<string>()
      if (seen.has(peer.secret)) {
        refuse(
          `transport.peers lists instance "${peer.instance}" twice with the same secret reference; ` +
            'entries for one instance must reference different secrets',
          `peers[${index}].secret`,
        )
      }
      seen.add(peer.secret)
      references.set(peer.instance, seen)
    }
    return peers
  }
  if (value !== null && typeof value === 'object') {
    const mapping = value as Record<string, unknown>
    if (Object.hasOwn(mapping, 'instance') && Object.hasOwn(mapping, 'secret')) {
      refuse(
        'transport.peers reads as one peer written without the list brackets; the list form is peers: [{ instance, secret }]',
        'peers',
      )
    }
    const entries = Object.entries(mapping)
    if (entries.length === 0) refuse('transport.peers must list at least one peer', 'peers')
    return entries.map(([instance, secret]) => ({
      instance: requiredText(instance, `peers.${instance}`),
      secret: requiredText(secret, `peers.${instance}`),
    }))
  }
  refuse('transport.peers must be a list of peers or a mapping of instance to secret reference', 'peers')
}

function parseListen(value: unknown): { host?: string; port?: number } | undefined {
  if (value === undefined) return undefined
  const listen = record(value, 'listen')
  return {
    ...(optionalText(listen.host, 'listen.host') === undefined ? {} : { host: listen.host as string }),
    ...(optionalPort(listen.port, 'listen.port') === undefined ? {} : { port: listen.port as number }),
  }
}

function parseDedupe(value: unknown): { ttlMs?: number; limit?: number } | undefined {
  if (value === undefined) return undefined
  const dedupe = record(value, 'dedupe')
  return {
    ...(optionalPort(dedupe.ttlMs, 'dedupe.ttlMs') === undefined ? {} : { ttlMs: dedupe.ttlMs as number }),
    ...(optionalWhole(dedupe.limit, 'dedupe.limit') === undefined ? {} : { limit: dedupe.limit as number }),
  }
}

/** Reads the transport block a profile declared, refusing a field this adapter never reads. */
export function parseP2PConfig(mount: AdapterMount): P2PAdapterConfig {
  const raw = mount.transport
  const unknown = Object.keys(raw).filter((key) => !FIELDS.has(key))
  if (unknown.length > 0) refuse(`transport names a field this adapter does not read: ${unknown.join(', ')}`)
  return {
    channel: mount.channel,
    botName: mount.wireBotName ?? mount.botName,
    ...(mount.status === undefined ? {} : { status: mount.status }),
    peers: parsePeers(raw.peers),
    ...(parseListen(raw.listen) === undefined ? {} : { listen: parseListen(raw.listen) }),
    ...(parseDedupe(raw.dedupe) === undefined ? {} : { dedupe: parseDedupe(raw.dedupe) }),
    ...(optionalWhole(raw.inflightTtlMs, 'inflightTtlMs') === undefined ? {} : { inflightTtlMs: raw.inflightTtlMs as number }),
    ...(optionalWhole(raw.sentAtWindowMs, 'sentAtWindowMs') === undefined ? {} : { sentAtWindowMs: raw.sentAtWindowMs as number }),
    ...(optionalWhole(raw.maxBodyBytes, 'maxBodyBytes') === undefined ? {} : { maxBodyBytes: raw.maxBodyBytes as number }),
    ...(optionalWhole(raw.waitMs, 'waitMs') === undefined ? {} : { waitMs: raw.waitMs as number }),
  }
}

export const createP2PAdapter: AdapterFactory = (mount, options) => new P2PAdapter(parseP2PConfig(mount), options)


export const plugin = {
  name: 'dsbot-channel/p2p',
  inject: [REGISTRY_SERVICE],
  apply(ctx: { get(key: string): unknown }): void {
    const registry = ctx.get(REGISTRY_SERVICE) as AdapterRegistry | undefined
    if (registry === undefined) {
      throw new ConfigError(
        '@dsbot-channel/p2p needs the registry from @dsbot-channel/core; mount its registry plugin first',
        [],
      )
    }
    if (registry.has('p2p')) return
    registry.builtin('p2p', createP2PAdapter)
  },
}
export default plugin
