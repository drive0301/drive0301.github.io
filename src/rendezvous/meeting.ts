import { RENDEZVOUS } from '../config';
import { randomId } from '../lib/random';
import { openMeeting, sealMeeting, type Meeting, type MeetingMessage } from './crypto';
import type { MeetingTransport } from './relayPool';

/**
 * The exchange through the meeting point. It only carries the same invite and
 * response codes the long-code mode uses, encrypted with the short code:
 *
 *   guest → "join"            (repeated until the invite arrives)
 *   host  → "offer"  invite   (sent in reply to each join, at most every 1.5 s)
 *   guest → "answer" response (repeated until the connection opens)
 *
 * The invite and response are then fully validated as in long-code mode,
 * and the 8-digit safety number still decides whether the connection is
 * trusted. Someone who guessed the code could at most try to connect, and
 * would show a different safety number.
 */
export class MeetingHost {
  private lastOfferAt = 0;
  private answering = false;
  private answered = false;
  private stopped = false;
  private readonly seen = new Set<string>();

  constructor(
    private readonly transport: MeetingTransport,
    private readonly meeting: Meeting,
    private readonly invite: Promise<string>,
    /** Returns true if the response was accepted. */
    private readonly onAnswer: (response: string) => Promise<boolean>,
  ) {
    transport.onMessage = (content) => void this.receive(content);
  }

  private async receive(content: string): Promise<void> {
    const message = await openMeeting(this.meeting, content);
    if (!message || this.stopped || this.seen.has(message.n)) return;
    this.seen.add(message.n);
    if (message.t === 'join') {
      const now = Date.now();
      if (this.answered || now - this.lastOfferAt < 1500) return;
      this.lastOfferAt = now;
      const invite = await this.invite;
      if (!this.isStopped()) await this.send({ from: 'host', t: 'offer', s: invite, n: randomId() });
    } else if (message.t === 'answer' && !this.answered && !this.answering) {
      this.answering = true;
      try {
        this.answered = await this.onAnswer(message.s);
      } finally {
        this.answering = false;
      }
    }
  }

  private async send(message: MeetingMessage): Promise<void> {
    this.transport.publish(await sealMeeting(this.meeting, message));
  }

  /** Read through a method: `stopped` can change while awaiting. */
  private isStopped(): boolean {
    return this.stopped;
  }

  stop(): void {
    this.stopped = true;
    this.transport.close();
  }
}

export class MeetingGuest {
  private gotOffer = false;
  private stopped = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly seen = new Set<string>();

  constructor(
    private readonly transport: MeetingTransport,
    private readonly meeting: Meeting,
    /** Called once with the host's invite; returns the response to send back. */
    private readonly onOffer: (invite: string) => Promise<string>,
    private readonly onError: (error: unknown) => void,
  ) {
    transport.onMessage = (content) => void this.receive(content);
  }

  start(): void {
    const join = () => void this.send({ from: 'guest', t: 'join', s: '', n: randomId() });
    join();
    this.timer = setInterval(join, RENDEZVOUS.joinRepeatMs);
  }

  private async receive(content: string): Promise<void> {
    const message = await openMeeting(this.meeting, content);
    if (!message || this.stopped || this.gotOffer || message.t !== 'offer' || this.seen.has(message.n)) return;
    this.seen.add(message.n);
    this.gotOffer = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    let response: string;
    try {
      response = await this.onOffer(message.s);
    } catch (error) {
      this.onError(error);
      return;
    }
    if (this.isStopped()) return;
    const answer = () => void this.send({ from: 'guest', t: 'answer', s: response, n: randomId() });
    answer();
    this.timer = setInterval(answer, RENDEZVOUS.answerRepeatMs);
  }

  private async send(message: MeetingMessage): Promise<void> {
    if (this.stopped) return;
    this.transport.publish(await sealMeeting(this.meeting, message));
  }

  /** Read through a method: `stopped` can change while awaiting. */
  private isStopped(): boolean {
    return this.stopped;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.transport.close();
  }
}
