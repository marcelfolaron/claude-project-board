// The board's modules import each other as './board', which Node does not
// resolve; this hook tries './board.ts' when such a relative import is not found.
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND' || !/^\.\.?\//.test(specifier) || /\.[cm]?[jt]sx?$/.test(specifier)) throw error
    return next(`${specifier}.ts`, context)
  }
}
