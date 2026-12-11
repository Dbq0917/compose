'use strict'

/** @typedef {import("koa").Middleware} Middleware */

/**
 * Compose `middleware` returning
 * a fully valid middleware comprised
 * of all those which are passed.
 *
 * @param {...(Middleware | Middleware[])} middleware
 * @return {Middleware}
 * @api public
 */

const compose = (...middleware) => {
  const funcs = middleware.flat()

  for (const fn of funcs) {
    if (typeof fn !== 'function') throw new TypeError('Middleware must be composed of functions!')
  }

  return async (ctx, next) => {
    // Per-invocation state so one composed middleware can serve
    // many concurrent requests without any shared mutable counters.
    let index = -1

    const dispatch = async (i) => {
      // A middleware must only travel down the chain once. Re-entering
      // an already visited layer means `next()` was called again (e.g.
      // from a stray timer or retry), which would replay middleware and
      // report the wrong error origin.
      if (i <= index) throw Error('next() called multiple times')
      index = i

      const fn = i === funcs.length
        ? next
        : funcs[i]
      if (!fn) return

      // Track this layer's own downstream call. The flags live on the
      // dispatch frame so concurrent invocations never interfere with
      // each other and a double `next()` is always rejected.
      let nextCalled = false
      let nextResolved = false
      const nextProxy = () => {
        if (nextCalled) throw Error('next() called multiple times')
        nextCalled = true

        const downstream = dispatch(i + 1)

        // `nextProxy` is intentionally synchronous and returns the
        // downstream promise itself instead of an async wrapper. When a
        // middleware forgets to await/return `next()`, the orphaned
        // promise already carries a rejection handler, so a failed
        // downstream can never surface as an unhandled rejection or
        // leave a peer waiting forever. The no-op handler does not
        // swallow anything: an awaited `next()` still rejects with the
        // original reason untouched (strings, objects and Errors all
        // propagate verbatim instead of being collapsed into a generic
        // Internal Server Error).
        if (downstream && typeof downstream.then === 'function') {
          downstream.then(
            () => { nextResolved = true },
            () => { nextResolved = true }
          )
          downstream.catch(() => {})
        } else {
          nextResolved = true
        }
        return downstream
      }

      const result = await fn(ctx, nextProxy)

      // The middleware returned while its downstream promise was still
      // pending (a missing `await`/`return`). Reject the outer chain
      // instead of letting the orphaned promise become an unhandled
      // rejection: upstream `finally` cleanup then always runs and the
      // response cannot be committed before downstream fails.
      if (nextCalled && !nextResolved) {
        throw Error(
          'Middleware resolved before downstream.\n\tYou are probably missing an await or return'
        )
      }
      return result
    }
    return dispatch(0)
  }
}

/**
 * Expose compositor.
 */

module.exports = compose
