// CodeMirror measures selection rectangles; jsdom has no layout engine.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
Range.prototype.getBoundingClientRect ??= () => new DOMRect()
