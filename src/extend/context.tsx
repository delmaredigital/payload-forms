'use client'

import { Component, createContext, useContext, useMemo, type ReactNode } from 'react'
import type { AdminExtension } from './types.js'

/** Every extension that is part of this admin panel. */
export const AdminExtensions = createContext<readonly AdminExtension[]>([])

/**
 * Makes the component you name as `admin` in the server part of your extension.
 * Payload puts it around the admin panel, where the builder and the inbox find it.
 */
export function createAdminExtension(extension: AdminExtension) {
  return function FormsExtension({ children }: { children?: ReactNode }) {
    const others = useContext(AdminExtensions)
    // Payload can put a provider in twice, for example when two plugins name it.
    const all = useMemo(() => [...others.filter(({ name }) => name !== extension.name), extension], [others])
    return <AdminExtensions value={all}>{children}</AdminExtensions>
  }
}

/** Keeps a mistake in one extension from taking the whole screen down. */
export class PanelBoundary extends Component<{ label: string; children: ReactNode }, { broken: boolean }> {
  override state = { broken: false }
  static getDerivedStateFromError() { return { broken: true } }
  override render() {
    return this.state.broken ? <p role="alert" className="pfb-problem">“{this.props.label}” stopped working here. Everything else still works.</p> : this.props.children
  }
}
