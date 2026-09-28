import { test } from 'node:test'
import assert from 'node:assert/strict'
import { beginMention, completeMention, mentionQuery, mentionSegments } from '../src/features/sessions/mention-query.ts'

test('an @ token is only recognized at the start or after whitespace, with the caret at its end and no selection', () => {
  assert.deepEqual(mentionQuery('@', 1), { start: 0, end: 1, query: '', quoted: false })
  assert.deepEqual(mentionQuery('look at @src/app', 16), { start: 8, end: 16, query: 'src/app', quoted: false })
  assert.deepEqual(mentionQuery('line one\n@docs', 14), { start: 9, end: 14, query: 'docs', quoted: false })
  assert.equal(mentionQuery('mail me@example.com', 19), null, 'e-mail addresses are not mentions')
  assert.equal(mentionQuery('@src/app', 4), null, 'the caret must sit at the end of the token')
  assert.equal(mentionQuery('@src/app', 2, 8), null, 'a selection never opens suggestions')
  assert.deepEqual(mentionQuery('@src/app done', 8), { start: 0, end: 8, query: 'src/app', quoted: false }, 'moving the caret back to the end of a token reopens it')
  assert.equal(mentionQuery('@src/app done', 12), null, 'the caret inside a later word is not a token')
  assert.equal(mentionQuery('@src/app ', 9), null)
  assert.equal(mentionQuery('text', 9), null)
})

test('quoted tokens stay open while typing inside the quotes', () => {
  assert.deepEqual(mentionQuery('see @"my docs/', 14), { start: 4, end: 14, query: 'my docs/', quoted: true })
  assert.deepEqual(mentionQuery('see @"my docs/"', 14), { start: 4, end: 15, query: 'my docs/', quoted: true }, 'the closing quote after the caret belongs to the token')
  assert.equal(mentionQuery('see @"my docs/notes.md" next', 23), null, 'a closed quoted token is complete')
})

test('beginMention inserts @ at the caret as its own token and reuses an existing one', () => {
  assert.deepEqual(beginMention('', 0), { text: '@', caret: 1 })
  assert.deepEqual(beginMention('Check this', 10), { text: 'Check this @', caret: 12 })
  assert.deepEqual(beginMention('Check this', 5), { text: 'Check @ this', caret: 7 })
  assert.deepEqual(beginMention('Check\n', 6), { text: 'Check\n@', caret: 7 })
  assert.deepEqual(beginMention('@src', 4), { text: '@src', caret: 4 })
  assert.deepEqual(beginMention('abc', 99), { text: 'abc @', caret: 5 })
})

test('completing a file adds a trailing space and completing a directory keeps the caret inside the token', () => {
  const file = { path: 'src/app.ts', kind: 'file' as const }
  const directory = { path: 'src', kind: 'directory' as const }
  assert.deepEqual(completeMention('look at @ap', mentionQuery('look at @ap', 11)!, file), { text: 'look at @src/app.ts ', caret: 20 })
  assert.deepEqual(completeMention('@ap and more', mentionQuery('@ap and more', 3)!, file), { text: '@src/app.ts and more', caret: 12 }, 'existing whitespace is not doubled')
  assert.deepEqual(completeMention('@s', mentionQuery('@s', 2)!, directory), { text: '@src/', caret: 5 })
  const spaced = completeMention('@my', mentionQuery('@my', 3)!, { path: 'my docs/notes.md', kind: 'file' })
  assert.deepEqual(spaced, { text: '@"my docs/notes.md" ', caret: 20 })
  const spacedDirectory = completeMention('@my', mentionQuery('@my', 3)!, { path: 'my docs', kind: 'directory' })
  assert.deepEqual(spacedDirectory, { text: '@"my docs/"', caret: 10 })
  assert.deepEqual(mentionQuery(spacedDirectory.text, spacedDirectory.caret), { start: 0, end: 11, query: 'my docs/', quoted: true }, 'typing continues inside the quotes')
  assert.deepEqual(completeMention(spacedDirectory.text, mentionQuery(spacedDirectory.text, spacedDirectory.caret)!, { path: 'my docs/notes.md', kind: 'file' }), { text: '@"my docs/notes.md" ', caret: 20 })
})

test('segments split mentions out of message text without trailing punctuation or bare words', () => {
  assert.deepEqual(mentionSegments('Fix @src/app.ts, then @"my docs/notes.md" and mail me@example.com @you @./x'), [
    { type: 'text', text: 'Fix ' },
    { type: 'mention', path: 'src/app.ts', raw: '@src/app.ts' },
    { type: 'text', text: ', then ' },
    { type: 'mention', path: 'my docs/notes.md', raw: '@"my docs/notes.md"' },
    { type: 'text', text: ' and mail me@example.com @you ' },
    { type: 'mention', path: './x', raw: '@./x' },
  ])
  assert.deepEqual(mentionSegments('plain text'), [{ type: 'text', text: 'plain text' }])
  assert.deepEqual(mentionSegments('@src/'), [{ type: 'mention', path: 'src/', raw: '@src/' }])
  assert.deepEqual(mentionSegments(''), [])
})
