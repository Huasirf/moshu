import { describe, expect, it } from 'vitest'
import { AUTHOR_LESSONS, getAuthorLesson } from '../author-lessons'

describe('built-in author lessons', () => {
  it('provides seven versioned exercises with distinct IDs and two transfer cases', () => {
    expect(AUTHOR_LESSONS.map(lesson => lesson.id)).toEqual([
      'recall-book-style',
      'natural-word-choice',
      'meaningful-actions',
      'adapt-story-mechanism',
      'verify-real-meme',
      'bounded-character-inference',
      'meaningful-setting',
    ])
    for (const lesson of AUTHOR_LESSONS) {
      expect(getAuthorLesson(lesson.id)).toBe(lesson)
      expect(Number.isSafeInteger(lesson.version) && lesson.version >= 1).toBe(true)
      expect([lesson.title, lesson.objective, lesson.instruction, lesson.task].every(text => text.trim())).toBe(true)
      expect(lesson.transferCases).toHaveLength(2)
      expect(new Set([lesson.task, ...lesson.transferCases]).size).toBe(3)
      expect(lesson.transferCases.every(text => text.trim())).toBe(true)
      expect(lesson.rubric).toHaveLength(5)
      expect(lesson.rubric.every(text => text.endsWith('0–2'))).toBe(true)
    }
  })

  it('accepts only exact string identifiers', () => {
    for (const value of [null, undefined, 1, {}, ['recall-book-style'], '__proto__', 'constructor', 'RECALL-BOOK-STYLE', ' recall-book-style ', 'fictional-course']) {
      expect(getAuthorLesson(value)).toBeUndefined()
    }
  })
})
