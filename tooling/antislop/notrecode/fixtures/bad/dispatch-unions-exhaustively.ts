type Shape = { readonly _tag: 'Circle'; readonly r: number } | { readonly _tag: 'Square'; readonly side: number }

export const area = (shape: Shape): number => {
  switch (shape._tag) {
    case 'Circle':
      return Math.PI * shape.r * shape.r
    case 'Square':
      return shape.side * shape.side
  }
}
