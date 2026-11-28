import { z } from 'zod';
import {
  MessagingAttachmentError,
  type InboundMessage,
  type InboundReaction,
  type MessagingAttachment,
  type MessagingChannel,
  type MessagingTransport,
} from '../../ports/messaging.ts';
import { errorCode } from '../../shared/error-code.ts';
import { signalText } from './format.ts';

const maxAttachmentBytes = 100 * 1024 * 1024;
const idleMs = 120_000;
const e164 = /^\+[1-9]\d{6,14}$/;

const attachment = z.object({
  id: z.string().min(1).max(512),
  contentType: z.string().max(200).optional(),
  filename: z.string().max(255).nullish(),
  size: z.number().int().nonnegative().optional(),
  voiceNote: z.boolean().optional(),
});
const dataMessage = z.object({
  timestamp: z.number().int().positive(),
  message: z.string().max(100_000).nullish(),
  attachments: z.array(attachment).max(32).optional(),
  sticker: z.object({ attachment: attachment.optional() }).passthrough().optional(),
  quote: z.object({ id: z.number().int().positive() }).passthrough().nullish(),
  reaction: z
    .object({
      emoji: z.string().max(32),
      targetSentTimestamp: z.number().int().positive(),
      isRemove: z.boolean().optional(),
    })
    .passthrough()
    .optional(),
  groupInfo: z.unknown().optional(),
  groupV2: z.unknown().optional(),
});
const envelope = z.object({
  sourceNumber: z.string().nullish(),
  source: z.string().nullish(),
  timestamp: z.number().int().positive().optional(),
  dataMessage: dataMessage.nullish(),
  syncMessage: z
    .object({
      sentMessage: dataMessage
        .extend({
          destinationNumber: z.string().nullish(),
          destination: z.string().nullish(),
        })
        .nullish(),
    })
    .passthrough()
    .nullish(),
});

export type SignalEnvironment = Record<string, string | undefined>;

export function signalEnabled(env: SignalEnvironment) {
  if (env.SIGNAL_ENABLED !== undefined && env.SIGNAL_ENABLED !== '')
    return env.SIGNAL_ENABLED === 'true';
  return Boolean(env.SIGNAL_HTTP_URL || env.SIGNAL_ACCOUNT);
}

function signalMissing(env: SignalEnvironment) {
  const missing: string[] = [];
  try {
    if (!['http:', 'https:'].includes(new URL(env.SIGNAL_HTTP_URL ?? '').protocol))
      missing.push('SIGNAL_HTTP_URL');
  } catch {
    missing.push('SIGNAL_HTTP_URL');
  }
  if (!e164.test(env.SIGNAL_ACCOUNT ?? '')) missing.push('SIGNAL_ACCOUNT');
  if (env.SIGNAL_ALLOWED_NUMBER && !e164.test(env.SIGNAL_ALLOWED_NUMBER))
    missing.push('SIGNAL_ALLOWED_NUMBER');
  return missing;
}

function redact(value: string) {
  return value.replace(/\+?\d{7,15}/g, '[number]').slice(0, 300);
}

function reason(cause: unknown) {
  if ((cause as { name?: unknown })?.name === 'TimeoutError') return 'timed out';
  const code = errorCode(cause);
  if (code) return code;
  return cause instanceof Error ? redact(cause.message) : undefined;
}

class SignalRpcError extends Error {}

export function createSignalTransport(
  env: SignalEnvironment,
  options: { fetch?: typeof fetch; retryMs?: (attempt: number) => number } = {},
): MessagingTransport {
  const request = options.fetch ?? fetch;
  const retryMs =
    options.retryMs ??
    ((attempt: number) => Math.min(2000 * 2 ** attempt, 60_000) * (1 + Math.random() * 0.2));
  const missing = signalMissing(env);
  const base = missing.length ? '' : env.SIGNAL_HTTP_URL!.replace(/\/+$/, '');
  const account = env.SIGNAL_ACCOUNT ?? '';
  const owner = env.SIGNAL_ALLOWED_NUMBER || account;
  const noteToSelf = owner === account;
  const channel: MessagingChannel = {
    id: 'signal',
    status: missing.length ? 'setup_required' : 'configured',
    missing,
    ...(missing.length ? {} : { accountId: account }),
    allowedSenderIds: missing.length ? [] : [owner],
    supportsAttachments: true,
    presenceMs: 10_000,
    available: false,
  };
  const lifetime = new AbortController();
  const incoming: InboundMessage[] = [];
  const reactions: InboundReaction[] = [];
  const sent = new Map<number, number>();
  const reacted = new Map<string, string>();
  let listener: (() => void) | undefined;
  let loop: Promise<void> | undefined;
  let closed = false;

  function remember(timestamp: number) {
    const now = Date.now();
    sent.set(timestamp, now);
    for (const [key, at] of sent) if (sent.size > 500 || now - at > 10 * 60_000) sent.delete(key);
  }

  async function rpc(method: string, params: Record<string, unknown>, signal?: AbortSignal) {
    let response: Response;
    try {
      response = await request(`${base}/api/v1/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `${method}-${Date.now()}`,
          method,
          params: { account, ...params },
        }),
        signal: AbortSignal.any([
          AbortSignal.timeout(method === 'send' ? 120_000 : 30_000),
          lifetime.signal,
          ...(signal ? [signal] : []),
        ]),
        redirect: 'error',
      });
    } catch (cause) {
      const detail = reason(cause);
      throw new SignalRpcError(
        `Signal ${method} could not reach signal-cli${detail ? `: ${detail}` : ''}.`,
        {
          cause,
        },
      );
    }
    const body = await response.json().catch(() => undefined);
    const parsed = z
      .object({
        result: z.unknown().optional(),
        error: z
          .object({ code: z.number().optional(), message: z.string().optional() })
          .passthrough()
          .optional(),
      })
      .safeParse(body);
    if (!response.ok || !parsed.success || parsed.data.error) {
      const error = parsed.success ? parsed.data.error : undefined;
      throw new SignalRpcError(
        `Signal ${method} failed with status ${response.status}${
          error?.code !== undefined ? `, code ${error.code}` : ''
        }${error?.message ? `: ${redact(error.message)}` : ''}.`,
      );
    }
    return parsed.data.result;
  }

  function target(input: { channelId: string; accountId: string; threadId: string }) {
    if (
      channel.status !== 'configured' ||
      input.channelId !== 'signal' ||
      input.accountId !== account ||
      input.threadId !== owner
    )
      throw new Error('The Signal target is unavailable.');
    return noteToSelf ? { noteToSelf: true } : { recipient: [owner] };
  }

  async function send(params: Record<string, unknown>) {
    const result = z
      .object({
        timestamp: z.number().int().positive(),
        results: z.array(z.object({ type: z.string().optional() }).passthrough()).optional(),
      })
      .parse(await rpc('send', params));
    const failed = result.results?.find((item) => item.type && item.type !== 'SUCCESS');
    if (failed) throw new SignalRpcError(`Signal delivery failed: ${redact(String(failed.type))}.`);
    remember(result.timestamp);
    return String(result.timestamp);
  }

  function inboundAttachment(
    file: z.infer<typeof attachment>,
    source?: 'sticker',
  ): MessagingAttachment {
    const mimeType = file.contentType || 'application/octet-stream';
    return {
      name: file.filename || (source ? 'sticker.webp' : file.voiceNote ? 'voice.m4a' : 'file'),
      mimeType,
      size: file.size ?? 0,
      ...(file.voiceNote ? { voice: true } : {}),
      ...(source ? { source } : {}),
      async read(signal) {
        if ((file.size ?? 0) > maxAttachmentBytes)
          throw new MessagingAttachmentError(maxAttachmentBytes);
        const result = await rpc('getAttachment', { id: file.id }, signal);
        const data =
          typeof result === 'string' ? result : z.object({ data: z.string() }).parse(result).data;
        if (data.length > Math.ceil(maxAttachmentBytes / 3) * 4)
          throw new MessagingAttachmentError(maxAttachmentBytes);
        return Buffer.from(data, 'base64');
      },
    };
  }

  function handle(payload: unknown) {
    const raw = z.object({ envelope: z.unknown() }).safeParse(payload);
    const parsed = envelope.safeParse(raw.success ? raw.data.envelope : payload);
    if (!parsed.success) return;
    const value = parsed.data;
    let sender: string | undefined;
    let message: z.infer<typeof dataMessage> | undefined;
    if (value.syncMessage) {
      const synced = value.syncMessage.sentMessage;
      if (!synced || !noteToSelf) return;
      if ((synced.destinationNumber ?? synced.destination) !== account) return;
      if (sent.delete(synced.timestamp)) return;
      sender = account;
      message = synced;
    } else {
      sender = value.sourceNumber ?? (e164.test(value.source ?? '') ? value.source! : undefined);
      if (!sender || sender === account || sender !== owner) return;
      message = value.dataMessage ?? undefined;
    }
    if (!message || message.groupInfo || message.groupV2) return;
    if (message.reaction) {
      const emoji = message.reaction.isRemove ? null : message.reaction.emoji || null;
      reactions.push({
        channelId: 'signal',
        accountId: account,
        senderId: sender,
        messageId: String(message.reaction.targetSentTimestamp),
        reaction: emoji,
      });
      listener?.();
      return;
    }
    const files = [
      ...(message.attachments ?? []).map((file) => inboundAttachment(file)),
      ...(message.sticker?.attachment
        ? [inboundAttachment(message.sticker.attachment, 'sticker')]
        : []),
    ].slice(0, 10);
    const text = (message.message ?? '').trim();
    if (!text && !files.length) return;
    incoming.push({
      channelId: 'signal',
      accountId: account,
      senderId: sender,
      messageId: String(message.timestamp),
      threadId: owner,
      text,
      ...(files.length ? { attachments: files } : {}),
      ...(message.quote ? { replyToMessageId: String(message.quote.id) } : {}),
      sentAt: new Date(message.timestamp),
    });
    listener?.();
  }

  async function healthy(signal: AbortSignal) {
    const response = await request(`${base}/api/v1/check`, {
      signal: AbortSignal.any([AbortSignal.timeout(10_000), signal]),
      redirect: 'error',
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error(`signal-cli health check returned status ${response.status}`);
  }

  async function listen() {
    let attempt = 0;
    while (!closed) {
      const connection = new AbortController();
      const signal = AbortSignal.any([connection.signal, lifetime.signal]);
      let activity = Date.now();
      const watchdog = setInterval(() => {
        if (Date.now() - activity < idleMs) return;
        activity = Date.now();
        healthy(signal).catch(() => connection.abort());
      }, 30_000);
      watchdog.unref();
      try {
        await healthy(signal);
        const response = await request(
          `${base}/api/v1/events?account=${encodeURIComponent(account)}`,
          { headers: { Accept: 'text/event-stream' }, signal, redirect: 'error' },
        );
        if (!response.ok || !response.body)
          throw new Error(`signal-cli events returned status ${response.status}`);
        channel.available = true;
        channel.error = undefined;
        attempt = 0;
        listener?.();
        const decoder = new TextDecoder();
        let buffer = '';
        let data: string[] = [];
        for await (const chunk of response.body) {
          activity = Date.now();
          buffer += decoder.decode(chunk, { stream: true });
          let newline: number;
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline).replace(/\r$/, '');
            buffer = buffer.slice(newline + 1);
            if (!line) {
              if (data.length) {
                try {
                  handle(JSON.parse(data.join('\n')));
                } catch {}
              }
              data = [];
            } else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
            if (buffer.length > 8 * 1024 * 1024)
              throw new Error('signal-cli sent an oversized event');
          }
        }
        throw new Error('signal-cli closed the event stream');
      } catch (cause) {
        if (closed) break;
        const detail = reason(cause);
        channel.available = false;
        channel.error = `Nod could not connect to signal-cli${detail ? `: ${detail}` : ''}. Check that the signal-cli daemon is running.`;
        listener?.();
      } finally {
        clearInterval(watchdog);
        connection.abort();
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, retryMs(attempt++));
        lifetime.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }
  }

  return {
    get channels() {
      return [channel];
    },
    onInput(next) {
      listener = next;
    },
    async poll(accept, _pair, react) {
      if (channel.status !== 'configured' || closed) return;
      loop ??= listen();
      while (!closed && incoming.length) {
        await accept(incoming[0]);
        incoming.shift();
      }
      while (!closed && reactions.length) {
        await react?.(reactions[0]);
        reactions.shift();
      }
    },
    async receive() {
      return { status: 404, body: { error: 'Signal does not use a webhook.' } };
    },
    async post(input) {
      const destination = target(input);
      const ids: string[] = [];
      const quote =
        input.replyToMessageId && /^\d{1,16}$/.test(input.replyToMessageId)
          ? { quoteTimestamp: Number(input.replyToMessageId), quoteAuthor: account }
          : {};
      const parts = signalText(input.text);
      const files: string[] = [];
      const unsent: string[] = [];
      for (const file of input.attachments ?? []) {
        try {
          if (!file.size || file.size > maxAttachmentBytes)
            throw new Error('The Signal file is too large.');
          const bytes = Buffer.from(await file.read(lifetime.signal));
          if (bytes.length !== file.size) throw new Error('The Signal file has changed.');
          const name = file.name.replace(/[;,\s]/g, '_');
          files.push(
            `data:${file.mimeType.split(';')[0]};filename=${name};base64,${bytes.toString('base64')}`,
          );
        } catch {
          lifetime.signal.throwIfAborted();
          unsent.push(file.name);
        }
      }
      const last = parts.length - 1;
      for (const [index, part] of parts.entries())
        if (index < last || !files.length)
          ids.push(
            await send({
              ...destination,
              message: part.text,
              ...(part.styles.length ? { textStyle: part.styles } : {}),
              ...(ids.length ? {} : quote),
            }),
          );
      if (files.length) {
        const caption = parts[last];
        ids.push(
          await send({
            ...destination,
            message: caption?.text ?? '',
            ...(caption?.styles.length ? { textStyle: caption.styles } : {}),
            attachments: files,
            ...(ids.length ? {} : quote),
          }),
        );
      }
      if (unsent.length) {
        const notice = await input.attachmentFailure?.(unsent.map((name) => ({ name })));
        for (const part of signalText(notice ?? ''))
          ids.push(
            await send({
              ...destination,
              message: part.text,
              ...(part.styles.length ? { textStyle: part.styles } : {}),
            }),
          );
      }
      if (!ids.length) throw new Error('Signal delivery was not confirmed.');
      return { id: ids[0], ids };
    },
    async react(input) {
      const destination = target(input);
      if (!/^\d{1,16}$/.test(input.messageId)) return 'unsupported';
      const previous = reacted.get(input.messageId);
      if (!input.reaction && !previous) return 'sent';
      await rpc(
        'sendReaction',
        {
          ...destination,
          emoji: input.reaction ?? previous,
          targetAuthor: owner,
          targetTimestamp: Number(input.messageId),
          ...(input.reaction ? {} : { remove: true }),
        },
        input.signal,
      );
      if (input.reaction) reacted.set(input.messageId, input.reaction);
      else reacted.delete(input.messageId);
      if (reacted.size > 500) reacted.delete(reacted.keys().next().value!);
      return 'sent';
    },
    async presence(input) {
      const destination = target(input);
      if (noteToSelf || !channel.available) return;
      await rpc('sendTyping', destination, input.signal);
    },
    async close() {
      if (closed) return;
      closed = true;
      lifetime.abort();
      await loop;
      incoming.length = 0;
      reactions.length = 0;
    },
  };
}
