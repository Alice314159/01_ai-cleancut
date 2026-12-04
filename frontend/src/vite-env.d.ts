/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  __CLEANCUT_API_BASE__?: string
  __CLEANCUT_MOBILE__?: boolean
}
