globalThis.fetch = input =>
  Promise.reject(new Error(`A test reached the network (${String(input)}). Tests never call a forge: use a scripted fetch or an in-memory forge strategy.`))
