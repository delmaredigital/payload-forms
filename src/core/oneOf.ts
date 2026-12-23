/**
 * The first of these that a package has. What only some versions of it export
 * can't be named in an import, and not as `module.name` either: Next.js looks
 * for it, and the site doesn't build.
 */
export const oneOf = <Found>(module: object, ...names: string[]): Found | undefined => {
  const name = names.find((name) => name in module)
  return name === undefined ? undefined : (module as Record<string, Found>)[name]
}
