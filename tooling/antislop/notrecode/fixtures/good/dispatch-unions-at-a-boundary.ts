type Shape = { readonly _tag: 'Circle'; readonly r: number } | { readonly _tag: 'Square'; readonly side: number }

const handlers: { readonly [Tag in Shape['_tag']]: (shape: Extract<Shape, { _tag: Tag }>) => number } = {
  Circle: shape => Math.PI * shape.r * shape.r,
  Square: shape => shape.side * shape.side,
}

export const area = (shape: Shape): number => handlers[shape._tag](shape)

export const kind = (value: { readonly kind: string }): string => {
  switch (value.kind) {
    case 'a':
      return 'a'
    default:
      return 'other'
  }
}
