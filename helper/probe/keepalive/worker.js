import { DurableObject } from 'cloudflare:workers'

// Sleeps while connections are quiet, and answers pings without waking up, like the planned meeting point.
export class Quiet extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  fetch() {
    if (this.ctx.getWebSockets().length >= 12) return new Response('full', { status: 429 })
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  webSocketClose(socket, code) { socket.close(code === 1005 || code === 1006 ? 1000 : code) }
}

export default {
  fetch: (request, env) => request.headers.get('Upgrade') === 'websocket'
    ? env.QUIET.get(env.QUIET.idFromName('test')).fetch(request)
    : new Response('Tincan keep-alive test')
}
