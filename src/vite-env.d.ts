/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the optional short-code rendezvous server, e.g. https://p2p.example.deno.net */
  readonly VITE_RENDEZVOUS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
