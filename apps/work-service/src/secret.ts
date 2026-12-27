const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

export class Secrets {
  /** Only this is stored: a leaked database opens nothing. */
  static async hashOf(secret: string) {
    return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))))
  }

  /** 256 random bits, with a prefix a secret scanner can look for. */
  static async fresh(prefix: 'work-token' | 'work-invitation') {
    const secret = `${prefix}-${hex(crypto.getRandomValues(new Uint8Array(32)))}`

    return { secret, hash: await Secrets.hashOf(secret) }
  }

  static freshId() {
    return hex(crypto.getRandomValues(new Uint8Array(8)))
  }
}
