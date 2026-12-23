'use client'

/*
 * For the admin part of an extension. Payload loads it on every page of the
 * admin panel, so nothing here may pull in the builder.
 */
import type { ReactNode } from 'react'

export { createAdminExtension } from './context.js'
export { useT } from '../builder/translate.js'
export { Check, NumberRow, SelectRow, TextRow } from '../builder/ui.js'
/** A heading with something under it, as the inbox has them. */
export const Section = ({ title, children }: { title: string; children: ReactNode }) => <div className="pfb-section"><h3>{title}</h3>{children}</div>

export type { AdminExtension, FormPanelProps, OutlinePanelProps, QuestionPanelProps, ResponsePanelProps } from './types.js'
export type { TypeOptions } from '../builder/editor.js'
export type { Plural, Texts, Translate, Translations } from '../builder/translate.js'
export type { Request, Result } from '../admin/request.js'
export type { Template, Theme } from '../templates/index.js'
