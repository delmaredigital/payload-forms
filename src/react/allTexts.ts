import { paymentTexts } from './paymentTexts.js'
import { formTexts } from './texts.js'

/** Every English text the form shows by itself. Pass your own through `messages`. */
export const defaultTexts: Record<string, string> = /* @__PURE__ */ Object.assign({}, formTexts, paymentTexts)
