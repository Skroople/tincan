import { MEETING_CLOSED } from '../../shared/group'
import { Conversation, type Env } from './conversation'
import { Meeting, closedWith } from './meeting'
export { Conversation, Meeting }

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Setup-Key',
  'Access-Control-Max-Age': '86400'
}

async function sameSecret(a: string, b: string) {
  const hash = (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return crypto.subtle.timingSafeEqual(await hash(a), await hash(b))
}

/** Where PCs of a group find each other. See meeting.ts. */
async function meet(request: Request, env: Env, group: string) {
  if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket only', { status: 426 })
  if (env.GROUPS === 'off') return closedWith(MEETING_CLOSED.off)
  const limit = await env.LIMIT?.limit({ key: request.headers.get('CF-Connecting-IP') ?? '' })
  if (limit && !limit.success) return closedWith(MEETING_CLOSED.busy)
  return env.MEETING.get(env.MEETING.idFromName(group)).fetch(request)
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const group = url.pathname.match(/^\/g\/([A-Za-z0-9_-]{22})\/ws$/)
  if (group && /^(host|guest)$/.test(url.searchParams.get('as') ?? '')) return meet(request, env, group[1])
  const match = url.pathname.match(/^\/c\/([A-Za-z0-9_-]{22})(\/.*)?$/)
  if (!match) return new Response('Not found', { status: 404 })

  // Only whoever deployed the server can create conversations on it.
  if (request.method === 'POST' && !match[2]) {
    const given = request.headers.get('X-Setup-Key') ?? ''
    if (!env.SETUP_KEY || !(await sameSecret(given, env.SETUP_KEY))) {
      return Response.json({ error: 'setup-key' }, { status: 403 })
    }
  }
  return env.CONVERSATION.get(env.CONVERSATION.idFromName(match[1])).fetch(request)
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS })
    const response = await route(request, env)
    if (response.status === 101) return response
    const withCors = new Response(response.body, response)
    for (const [name, value] of Object.entries(CORS)) withCors.headers.set(name, value)
    return withCors
  }
} satisfies ExportedHandler<Env>
