import { describe, expect, test } from 'vitest'
import { takeBatch } from '@dsbot-channel/core/turn-batch.js'

const queue = (sizes: readonly number[]) => sizes.map((chars, index) => ({ eventKey: `e${index + 1}`, chars }))

describe('how many messages make one turn', () => {
  test('an empty queue takes nothing', () => {
    expect(takeBatch([], { maxBatch: 10, maxChars: 8000 })).toBe(0)
  })

  test('the batch cap cuts the queue at a fixed size', () => {
    expect(takeBatch(queue([1, 1, 1, 1, 1, 1, 1]), { maxBatch: 3, maxChars: 8000 })).toBe(3)
  })

  test('everything fits when both limits allow it', () => {
    expect(takeBatch(queue([10, 10, 10]), { maxBatch: 5, maxChars: 100 })).toBe(3)
  })

  test('a message that would overflow the characters waits for the next turn', () => {
    expect(takeBatch(queue([60, 60]), { maxBatch: 10, maxChars: 100 })).toBe(1)
  })

  test('a single message over the character limit still goes on its own', () => {
    expect(takeBatch(queue([300]), { maxBatch: 10, maxChars: 100 })).toBe(1)
    expect(takeBatch(queue([300, 10]), { maxBatch: 10, maxChars: 100 })).toBe(1)
  })

  test('a batch exactly at the character limit is taken, and one byte more is not', () => {
    expect(takeBatch(queue([50, 49]), { maxBatch: 10, maxChars: 100 })).toBe(2)
    expect(takeBatch(queue([50, 50]), { maxBatch: 10, maxChars: 100 })).toBe(1)
  })
})

