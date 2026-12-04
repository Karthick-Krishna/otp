declare module 'smpp' {
  import type { EventEmitter } from 'node:events';

  export interface SmppPdu {
    command_status: number;
    message_id?: string;
    short_message?: { message?: string | Buffer } | string | Buffer;
    esm_class?: number;
    [key: string]: unknown;
  }

  export interface SmppSession extends EventEmitter {
    connect(): void;
    close(callback?: () => void): void;
    bind_transceiver(
      options: {
        system_id: string;
        password: string;
        system_type?: string;
        interface_version?: number;
      },
      callback: (pdu: SmppPdu) => void
    ): void;
    bind_transmitter(
      options: {
        system_id: string;
        password: string;
        system_type?: string;
        interface_version?: number;
      },
      callback: (pdu: SmppPdu) => void
    ): void;
    enquire_link(callback?: (pdu: SmppPdu) => void): void;
    submit_sm(options: Record<string, unknown>, callback: (pdu: SmppPdu) => void): void;
    send(pdu: Record<string, unknown>): void;
  }

  export function connect(options: { url: string; auto_enquire_link_period?: number }): SmppSession;
}
