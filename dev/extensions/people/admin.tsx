'use client'

import { Check, createAdminExtension, Section, SelectRow, type FormPanelProps, type QuestionPanelProps, type ResponsePanelProps } from '@delmaredigital/payload-forms/extend'
import { useEffect, useState } from 'react'
import { check, NAME, ROLES, ROLE_TYPES, rolesOf, type Role, type Settings } from './shared.ts'

const LABELS: Record<Role, string> = { name: 'Their name', email: 'Their email', phone: 'Their phone number' }

function QuestionPanel({ question, value, onChange }: QuestionPanelProps<Role>) {
  const roles = ROLES.filter((role) => ROLE_TYPES[role] === question.type || role === value)
  if (!roles.length) return null
  return (
    <SelectRow
      label="About the person" value={value ?? ''} hint="Connects this answer to People."
      options={[{ value: '', label: 'Nothing' }, ...roles.map((role) => ({ value: role, label: LABELS[role] }))]}
      onChange={(role) => onChange((role || undefined) as Role | undefined)}
    />
  )
}

function FormPanel({ value, onChange, definition }: FormPanelProps<Settings>) {
  const ready = rolesOf(definition).some(({ role }) => role === 'email')
  return <Check label="Add everyone who sends this form" checked={value?.save === true} onChange={(save) => onChange(save ? { save } : undefined)} hint={ready ? 'Someone whose email address is already there stays as they are.' : 'First open the email question and choose “Their email” under “About the person”.'} />
}

function ResponsePanel({ response, definition, request, adminURL }: ResponsePanelProps) {
  const question = rolesOf(definition).find(({ role }) => role === 'email')?.question.id
  const email = question && response.answers[question]
  const [person, setPerson] = useState<{ id: number; name?: string; email: string }>()
  useEffect(() => {
    if (typeof email !== 'string') return
    let gone = false
    void request<{ docs: { id: number; name?: string; email: string }[] }>(`/people?${new URLSearchParams({ depth: '0', limit: '1', 'where[email][equals]': email.toLowerCase() })}`).then((result) => { if (!gone && result.ok) setPerson(result.data.docs[0]) })
    return () => { gone = true }
  }, [email, request])
  if (!person) return null
  return <Section title="In People"><p><a href={adminURL(`/collections/people/${person.id}`)}>{person.name || person.email}</a></p></Section>
}

export const PeopleAdmin = createAdminExtension<Settings, Role>({
  name: NAME, label: 'People', check,
  panels: { question: QuestionPanel, form: FormPanel, response: ResponsePanel },
})
