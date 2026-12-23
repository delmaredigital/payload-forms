'use client'

import { Check, createAdminExtension, Section, SelectRow, useT, type FormPanelProps, type QuestionPanelProps, type ResponsePanelProps } from '@delmaredigital/payload-forms/extend'
import { useEffect, useState } from 'react'
import { check, NAME, ROLES, ROLE_TYPES, rolesOf, type Role, type Settings } from './shared.ts'

const LABELS: Record<Role, string> = { name: 'Their name', email: 'Their email', phone: 'Their phone number' }
/** By the English texts. Only for what this extension says itself. */
const translations = { de: {
  People: 'Personen', 'In People': 'Unter „Personen“', 'Add to people': 'Zu Personen hinzufügen',
  'Their name': 'Name', 'Their email': 'E-Mail-Adresse', 'Their phone number': 'Telefonnummer',
  'About the person': 'Angabe zur Person', 'Connects this answer to People.': 'Verbindet diese Antwort mit „Personen“.', Nothing: 'Keine',
  'Add everyone who sends this form': 'Alle hinzufügen, die dieses Formular senden',
  'Someone whose email address is already there stays as they are.': 'Personen, deren E-Mail-Adresse es schon gibt, bleiben unverändert.',
  'First open the email question and choose “Their email” under “About the person”.': 'Öffnen Sie zuerst die E-Mail-Frage und wählen Sie „E-Mail-Adresse“ unter „Angabe zur Person“.',
  'To save people, choose the question that asks for their email.': 'Um Personen zu speichern, wählen Sie die Frage nach ihrer E-Mail-Adresse.',
} }

function QuestionPanel({ question, value, onChange }: QuestionPanelProps<Role>) {
  const t = useT()
  const roles = ROLES.filter((role) => ROLE_TYPES[role] === question.type || role === value)
  if (!roles.length) return null
  return (
    <SelectRow
      label={t('About the person')} value={value ?? ''} hint={t('Connects this answer to People.')}
      options={[{ value: '', label: t('Nothing') }, ...roles.map((role) => ({ value: role, label: t(LABELS[role]) }))]}
      onChange={(role) => onChange((role || undefined) as Role | undefined)}
    />
  )
}

function FormPanel({ value, onChange, definition }: FormPanelProps<Settings>) {
  const t = useT()
  const ready = rolesOf(definition).some(({ role }) => role === 'email')
  return <Check label={t('Add everyone who sends this form')} checked={value?.save === true} onChange={(save) => onChange(save ? { save } : undefined)} hint={ready ? t('Someone whose email address is already there stays as they are.') : t('First open the email question and choose “Their email” under “About the person”.')} />
}

function ResponsePanel({ response, definition, request, adminURL }: ResponsePanelProps) {
  const t = useT()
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
  return <Section title={t('In People')}><p><a href={adminURL(`/collections/people/${person.id}`)}>{person.name || person.email}</a></p></Section>
}

export const PeopleAdmin = createAdminExtension<Settings, Role>({
  name: NAME, label: 'People', check, translations,
  panels: { question: QuestionPanel, form: FormPanel, response: ResponsePanel },
})
