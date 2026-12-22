import type { FollowUp, FormDefinition, FormDesign, FormImage, Question, Rule } from '../core/index.js'
import { themes } from './themes.js'

export interface Template {
  id: string
  name: string
  description: string
  category: 'Events' | 'People' | 'Feedback' | 'Requests' | 'Start' | (string & {})
  definition: FormDefinition
  /** What happens after someone sends it. Editors can change it like their own. */
  followUps?: readonly FollowUp[]
  /** What extensions keep on the form, by name. */
  extensions?: Record<string, unknown>
}

/** Pictures that come with the plugin. The server fills in the address of its own API. */
export const ART_PREFIX = '/api/forms/art/'
export const artNames = ['supper', 'planting', 'pottery', 'retreat'] as const
const art = (name: (typeof artNames)[number], focusX: number, focusY: number): FormImage => ({ url: `${ART_PREFIX}${name}.svg`, focusX, focusY })

const look = (id: string, extra: Partial<FormDesign> = {}): FormDesign => ({ display: 'page', ...themes.find((theme) => theme.id === id)!.design, ...extra })
const ask = (id: string, type: string, label: string, rest: Omit<Question, 'id' | 'type' | 'label'> = {}): Question => ({ id, type, label, ...rest })
const slug = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const choices = (...labels: string[]) => ({ choices: labels.map((label) => ({ id: slug(label), label })) })
const when = (question: string, operator: Rule['conditions'][number]['operator'], value?: Rule['conditions'][number]['value']): Rule =>
  ({ match: 'all', conditions: [{ question, operator, ...(value !== undefined && { value }) }] })
const name = (extra: Partial<Question> = {}) => ask('name', 'shortText', 'Your name', { required: true, settings: { purpose: 'name' }, ...extra })
const email = (help?: string) => ask('email', 'email', 'Email', { required: true, ...(help && { help }) })

export const templates: readonly Template[] = [
  {
    id: 'blank', name: 'Blank form', description: 'One page and one question. Build the rest yourself.', category: 'Start',
    definition: { design: look('site'), pages: [{ id: 'page-1', questions: [name()] }] },
  },
  {
    id: 'contact', name: 'Contact', description: 'A short message, sent to the right person.', category: 'Requests',
    definition: {
      design: look('site'), submitLabel: 'Send message',
      pages: [{
        id: 'message-page', title: 'Get in touch', description: 'We read every message and reply within two working days.',
        questions: [
          name({ width: 'half' }), { ...email(), width: 'half' },
          ask('topic', 'dropdown', 'What’s it about?', { required: true, settings: choices('A general question', 'Something isn’t working', 'Working together') }),
          ask('page-link', 'url', 'Which page has the problem?', { showWhen: when('topic', 'is', 'something-isn-t-working') }),
          ask('message', 'longText', 'Your message', { required: true, settings: { maxLength: 4000 } }),
        ],
      }],
      confirmation: { title: 'Your message is on its way', message: 'We’ll reply to the email address you gave us.' },
    },
  },
  {
    id: 'event-sign-up', name: 'Event sign-up', description: 'Guests, meals and dietary needs, one question at a time.', category: 'Events',
    definition: {
      design: look('dusk', { display: 'question' }), submitLabel: 'Save my seat',
      welcome: { title: 'Community supper', message: 'One long table, good food and new neighbors.\n\nFriday, March 12, 6:30 pm, in the orchard.', button: 'Save a seat', layout: 'background', image: art('supper', 60, 70), shade: 66 },
      pages: [
        { id: 'you', title: 'About you', layout: 'left', image: art('supper', 66, 60), questions: [name(), email('We’ll send the details here.')] },
        {
          id: 'table', title: 'At the table', layout: 'left', image: art('supper', 66, 60),
          questions: [
            ask('guests', 'radio', 'How many of you are coming?', { required: true, settings: choices('Just me', 'Two of us', 'Three or more') }),
            ask('how-many', 'number', 'How many people in all?', { required: true, showWhen: when('guests', 'is', 'three-or-more'), settings: { min: 3, max: 12, integer: true } }),
            ask('diet', 'checkboxes', 'Anything you don’t eat?', { help: 'Leave this empty if you eat everything.', settings: choices('Meat', 'Fish', 'Dairy', 'Gluten', 'Nuts', 'Something else') }),
            ask('diet-detail', 'shortText', 'What should the kitchen know?', { required: true, showWhen: when('diet', 'includes', 'something-else') }),
          ],
        },
      ],
      confirmation: { title: 'You’re on the list', message: 'Bring a sweater. It gets cool after sunset.', layout: 'background', image: art('supper', 60, 70), shade: 66 },
    },
  },
  {
    id: 'volunteer', name: 'Volunteer sign-up', description: 'Shifts, skills and an emergency contact.', category: 'People',
    definition: {
      design: look('orchard'), submitLabel: 'Count me in',
      pages: [
        {
          id: 'you', title: 'Help us plant 200 trees', description: 'Saturday, April 10. No experience needed. We bring the tools.', layout: 'left', image: art('planting', 52, 60),
          questions: [
            name({ width: 'half' }), ask('phone', 'phone', 'Phone', { width: 'half', help: 'Only used on the day.' }), email(),
            ask('shift', 'radio', 'When can you come?', { required: true, settings: choices('Morning, 9 to 12', 'Afternoon, 1 to 4', 'All day') }),
            ask('lunch', 'checkbox', 'I’d like the free lunch', { showWhen: when('shift', 'is', 'all-day') }),
          ],
        },
        {
          id: 'safety', title: 'A few things for safety', layout: 'left', image: art('planting', 78, 80),
          questions: [
            ask('age', 'radio', 'Are you 18 or older?', { required: true, settings: choices('Yes', 'No') }),
            ask('guardian', 'shortText', 'Name of the parent or guardian coming with you', { required: true, showWhen: when('age', 'is', 'no') }),
            ask('contact-name', 'shortText', 'Emergency contact', { required: true, width: 'half' }), ask('contact-phone', 'phone', 'Their phone number', { required: true, width: 'half' }),
            ask('photos', 'checkbox', 'You may use photos of me on your website'),
          ],
        },
      ],
      confirmation: { title: 'Thank you. See you in the field!', message: 'Wear sturdy shoes and bring a water bottle.', layout: 'top', image: art('planting', 50, 62) },
    },
  },
  {
    id: 'feedback', name: 'Feedback', description: 'A rating, then a follow-up that fits the answer.', category: 'Feedback',
    definition: {
      design: look('signal', { display: 'question' }), submitLabel: 'Send feedback',
      welcome: { title: 'How did we do?', message: 'Four questions. It takes about a minute.', button: 'Let’s go' },
      pages: [{
        id: 'questions',
        questions: [
          ask('rating', 'rating', 'How was your experience?', { required: true, settings: { max: 5, look: 'stars', lowLabel: 'Poor', highLabel: 'Excellent' } }),
          ask('wrong', 'longText', 'Sorry to hear that. What went wrong?', { showWhen: when('rating', 'atMost', 3) }),
          ask('best', 'longText', 'What did you like most?', { showWhen: when('rating', 'atLeast', 4) }),
          ask('recommend', 'rating', 'How likely are you to recommend us?', { settings: { max: 10, look: 'numbers', lowLabel: 'Not likely', highLabel: 'Very likely' } }),
          ask('reply', 'email', 'Where can we write back, if you’d like a reply?', { help: 'You can leave this empty.' }),
        ],
      }],
      confirmation: { title: 'Thanks for telling us', message: 'We read every answer.' },
    },
  },
  {
    id: 'course-application', name: 'Application', description: 'Experience, motivation and a preferred start.', category: 'People',
    definition: {
      design: look('kiln'), submitLabel: 'Apply',
      pages: [
        {
          id: 'about', title: 'Ten weeks at the wheel', description: 'Our evening pottery course has room for eight people. Tell us a little about yourself.', layout: 'top', image: art('pottery', 50, 28),
          questions: [
            ask('first-name', 'shortText', 'First name', { required: true, width: 'half', settings: { purpose: 'given-name' } }),
            ask('last-name', 'shortText', 'Last name', { required: true, width: 'half', settings: { purpose: 'family-name' } }),
            email(),
          ],
        },
        {
          id: 'experience', title: 'You and clay', layout: 'top', image: art('pottery', 50, 72),
          questions: [
            ask('level', 'radio', 'Have you worked with clay before?', { required: true, settings: choices('Never', 'Once or twice', 'I do it regularly') }),
            ask('work', 'url', 'A link to something you made', { showWhen: when('level', 'is', 'i-do-it-regularly') }),
            ask('why', 'longText', 'Why would you like to join?', { required: true, settings: { maxLength: 1500 } }),
            ask('start', 'date', 'Earliest date you could start'),
          ],
        },
      ],
      confirmation: { title: 'We’ve got your application', message: 'You’ll hear from us within a week.' },
    },
  },
  {
    id: 'retreat-registration', name: 'Registration', description: 'Rooms, arrival, address and terms to accept.', category: 'Events',
    definition: {
      design: look('lake'), submitLabel: 'Register',
      welcome: { title: 'A weekend by the lake', message: 'Two nights, long walks and no phone signal.\n\nMay 14 to 16', button: 'Register', layout: 'right', image: art('retreat', 34, 60) },
      pages: [
        { id: 'you', title: 'Your details', questions: [name({ width: 'half' }), ask('phone', 'phone', 'Phone', { width: 'half' }), email(), ask('address', 'address', 'Home address', { required: true })] },
        {
          id: 'stay', title: 'Your stay',
          questions: [
            ask('room', 'radio', 'Which room would you like?', { required: true, settings: choices('A room to myself', 'Share with someone I know', 'Share with anyone') }),
            ask('roommate', 'shortText', 'Who are you sharing with?', { required: true, showWhen: when('room', 'is', 'share-with-someone-i-know') }),
            ask('arrival', 'time', 'About what time will you arrive?', { help: 'Rooms are ready from 3 pm.' }),
            ask('terms', 'checkbox', 'I understand that places are paid for in advance', { required: true }),
          ],
        },
      ],
      confirmation: { title: 'See you at the lake', message: 'We’ll email you directions and a packing list.', layout: 'background', image: art('retreat', 50, 60), shade: 70 },
    },
  },
  {
    id: 'request', name: 'Internal request', description: 'What’s needed, by when and how urgent.', category: 'Requests',
    definition: {
      design: look('midnight'), submitLabel: 'Send request',
      pages: [{
        id: 'request', title: 'Ask the facilities team', description: 'For repairs, rooms and equipment.',
        questions: [
          name({ width: 'half' }), { ...email(), width: 'half' },
          ask('kind', 'radio', 'What do you need?', { required: true, settings: choices('A repair', 'A room', 'Equipment') }),
          ask('where', 'shortText', 'Where is it?', { required: true, showWhen: when('kind', 'is', 'a-repair') }),
          ask('urgent', 'radio', 'How urgent is it?', { required: true, showWhen: when('kind', 'is', 'a-repair'), settings: choices('It’s a safety risk', 'It stops me working', 'It can wait') }),
          ask('needed', 'date', 'When do you need it?', { required: true, width: 'half', showWhen: when('kind', 'isAnyOf', ['a-room', 'equipment']) }),
          ask('people', 'number', 'For how many people?', { width: 'half', showWhen: when('kind', 'is', 'a-room'), settings: { min: 1, max: 500, integer: true } }),
          ask('details', 'longText', 'Anything else we should know?'),
        ],
      }],
      confirmation: { title: 'We’re on it', message: 'You’ll get an email when someone picks this up.' },
    },
  },
]
