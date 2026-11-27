// Type declarations for runtime modules that ship without .d.ts files.

declare module "openclaw/plugin-sdk/secret-file-runtime" {
  export function tryReadSecretFileSync(
    filePath: string | undefined,
    label: string,
    options?: {
      rejectSymlink?: boolean;
      credentialDiagnostic?: { configPath: string; report: (diagnostic: unknown) => void };
    },
  ): string | undefined;
}

declare module "openclaw/plugin-sdk/fetch-runtime" {
  export function captureEffectAuthority(): {
    readonly active: boolean;
    run<T>(run: () => T): T;
    initiate<T>(effect: () => T | Promise<T>): Promise<T>;
  };
}

declare module "openclaw/plugin-sdk/markdown-table-runtime" {
  export function resolveMarkdownTableMode(params: {
    cfg?: unknown;
    channel?: string | null;
    accountId?: string | null;
  }): "off" | "bullets" | "code" | "block";
}

declare module "ltx" {
  export class Element {
    name: string;
    attrs: Record<string, string | undefined>;
    children: Array<Element | string>;
    is(name: string, xmlns?: string): boolean;
    getChild(name: string, xmlns?: string): Element | undefined;
    getChildren(name: string, xmlns?: string): Element[];
    getChildText(name: string, xmlns?: string): string | null;
    getText(): string;
    toString(): string;
  }
  export function parse(xml: string): Element;
}

declare module "@xmpp/client" {
  import type { Element } from "ltx";
  type XmlChild = Element | string | null | undefined | false;
  export function xml(name: string, attrs?: Record<string, string | number | undefined> | null, ...children: XmlChild[]): Element;
  export interface XmppEntity {
    status: string;
    jid: unknown;
    reconnect: { stop(): void };
    iqCaller: { request(stanza: Element, timeout?: number): Promise<Element> };
    on(event: "stanza" | "element", listener: (element: Element) => void): this;
    on(event: "error", listener: (error: unknown) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
    prependListener(event: "element", listener: (element: Element) => void): this;
    start(): Promise<{ toString(): string }>;
    stop(): Promise<void>;
    disconnect(): Promise<void>;
    send(element: Element): Promise<void>;
    isSecure(): boolean;
  }
  export function client(options: Record<string, unknown>): XmppEntity;
}
