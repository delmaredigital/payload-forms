'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { Boundary } from '../react/Boundary.js'
import type { AdminExtension } from './types.js'

/** Every extension that is part of this admin panel. */
export const AdminExtensions = createContext<readonly AdminExtension[]>([])

/**
 * Makes the component you name as `admin` in the server part of your extension.
 * Payload puts it around the admin panel, where the builder and the inbox find it.
 */
export function createAdminExtension<Settings = any, Value = any>(extension: AdminExtension<Settings, Value>) {
  return function FormsExtension({ children }: { children?: ReactNode }) {
    const others = useContext(AdminExtensions)
    const all = useMemo(() => {
      const same = others.find(({ name }) => name === extension.name)
      // Payload can put a provider in twice, for example when two plugins name it. Another one with its name is a mistake.
      if (same && same !== extension) console.error(`[payload-forms] Two different extensions are called "${extension.name}". Only the first one is used.`)
      return same ? others : [...others, extension]
    }, [others])
    return <AdminExtensions value={all}>{children}</AdminExtensions>
  }
}

/** Keeps a mistake in one extension from taking the whole screen down. */
export const PanelBoundary = ({ label, children }: { label: string; children: ReactNode }) =>
  <Boundary fallback={<p role="alert" className="pfb-problem">“{label}” stopped working here. Everything else still works.</p>}>{children}</Boundary>
