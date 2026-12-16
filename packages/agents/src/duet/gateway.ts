import type { LoopChunk, LoopMessage } from '../tools/agent_loop.ts'
import type { Profile } from './profiles.ts'

/** Only operator-configured routes. Never infer a provider or send a job to a default public endpoint. */
export function gatewayModel(profile: Profile, env = process.env) {
  if (profile === 'duet' || !env.DUET_GATEWAY_URL?.trim() || !env.DUET_GATEWAY_KEY?.trim()) return
  return env[`DUET_${profile.toUpperCase()}_MODEL`]?.trim() || undefined
}

/** An OpenAI-style chat message (what /v1/chat/completions takes). */
export type GatewayMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: Array<{ type: 'function'; id: string; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; content: string }

// Ollama matches results by name/order, OpenAI-compatible gateways require matching call IDs.
export function gatewayMessages(messages: LoopMessage[]): GatewayMessage[] {
  const pending: string[] = []
  let seq = 0
  return messages.map((m) => {
    if (m.role === 'tool') {
      const id = pending.shift()
      if (!id) throw new Error('Missing tool call in Duet checkpoint')
      return { role: 'tool', tool_call_id: id, content: m.content }
    }
    if (m.role === 'assistant' && m.tool_calls?.length) {
      const toolCalls = m.tool_calls.map(({ function: fn }) => {
        const id = `call_${++seq}`
        pending.push(id)
        return {
          type: 'function' as const,
          id,
          function: {
            name: fn.name,
            arguments: JSON.stringify(fn.arguments ?? {}),
          },
        }
      })
      return { role: 'assistant', content: m.content || null, tool_calls: toolCalls }
    }
    if (m.role !== 'user' && m.role !== 'system' && m.role !== 'assistant') {
      throw new Error('Unsupported Duet message role')
    }
    return { role: m.role, content: m.content } as GatewayMessage
  })
}

/**
 * One chat turn through an OpenAI-style endpoint. In the new core this is the model gateway's own
 * /v1/chat/completions (or the gateway called in-process through `post`); the openai SDK the
 * original loaded is not needed for one non-streaming POST.
 */
export async function* gatewayChat(req: {
  model: string
  messages: LoopMessage[]
  tools?: unknown[]
  signal?: AbortSignal
  /** Send the request yourself (the core passes its gateway). Default: POST to DUET_GATEWAY_URL. */
  post?: (body: Record<string, unknown>, signal?: AbortSignal) => Promise<{ status: number; body: any }>
}): AsyncGenerator<LoopChunk> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: gatewayMessages(req.messages),
    ...(req.tools?.length ? { tools: req.tools } : {}),
    stream: false,
  }
  let post = req.post
  if (!post) {
    const baseURL = process.env.DUET_GATEWAY_URL?.trim()
    const apiKey = process.env.DUET_GATEWAY_KEY?.trim()
    if (!baseURL || !apiKey) throw new Error('Duet gateway unavailable')
    post = async (b, signal) => {
      const res = await fetch(`${baseURL.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(b),
        signal: signal ?? AbortSignal.timeout(120_000),
      })
      const text = await res.text()
      let json: any = null
      try {
        json = text ? JSON.parse(text) : null
      } catch {
        json = null
      }
      return { status: res.status, body: json }
    }
  }
  const result = await post(body, req.signal).catch(() => {
    throw new Error('Duet gateway request failed')
  })
  if (result.status < 200 || result.status >= 300) throw new Error(`Duet gateway request failed (HTTP ${result.status})`)
  const choice = result.body?.choices?.[0]
  if (!choice || !['stop', 'tool_calls'].includes(choice.finish_reason)) {
    throw new Error(`Gateway did not complete the turn (${choice?.finish_reason ?? 'empty'})`)
  }
  const calls = (choice.message?.tool_calls as Array<{ type: string; function: { name: string; arguments: string } }> | undefined)?.map((call) => {
    if (call.type !== 'function') throw new Error('Unsupported gateway tool call')
    return { function: { name: call.function.name, arguments: call.function.arguments } }
  })
  yield { message: { content: choice.message?.content ?? '', tool_calls: calls }, done: true }
}
