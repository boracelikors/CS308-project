// @vitest-environment jsdom
// Reading, answering and closing a conversation in the real app (SCRUM-88)
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from '../App.jsx'
import { startFakeServer } from './fakeSupportServer.js'

let server
beforeEach(() => {
  server = startFakeServer()
  window.history.replaceState(null, '', '/support')
})
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

async function claim(name = 'Ayşe Demo') {
  await userEvent.click(await screen.findByRole('button', { name: `Claim conversation with ${name}` }))
  return screen.findByRole('log', { name: `Messages with ${name}` })
}
const customerWrites = (id, values) => {
  const message = server.write(id, values)
  act(() => server.emit({ type: 'message.new', message }))
}
const textsIn = (log) => [...log.querySelectorAll('.support-text')].map((p) => p.textContent)

test('the agent and the customer write to each other live', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  const log = await claim()
  customerWrites(1, { body: 'Can I return the microphone?' })
  const input = screen.getByLabelText('Message to Ayşe Demo')
  expect(document.activeElement).toBe(input)
  await userEvent.type(input, 'Yes, you can.{Enter}')
  expect(await within(log).findByText('Yes, you can.')).toBeTruthy()
  expect(textsIn(log)).toEqual(['Can I return the microphone?', 'Yes, you can.'])
  expect(input.value).toBe('')
})

test('Shift + Enter starts a new line and an empty message is not sent', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  await claim()
  const input = screen.getByLabelText('Message to Ayşe Demo')
  await userEvent.type(input, '{Enter}')
  expect(screen.getByRole('alert').textContent).toBe('Write a message first.')
  await userEvent.type(input, 'One{Shift>}{Enter}{/Shift}Two')
  expect(input.value).toBe('One\nTwo')
  expect(server.messages).toEqual([])
})

test('customer text is shown as text, never as HTML', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  const log = await claim()
  customerWrites(1, { body: '<img src=x onerror=alert(1)>' })
  expect(textsIn(log)).toEqual(['<img src=x onerror=alert(1)>'])
  expect(log.querySelector('img')).toBeNull()
})

test('a file from the customer can be downloaded', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  const log = await claim()
  customerWrites(1, { attachment: { id: 7, fileName: 'invoice.pdf', contentType: 'application/pdf', kind: 'pdf', sizeBytes: 46_080, url: '/support/attachments/7' } })
  const link = within(log).getByRole('link', { name: 'Download invoice.pdf (45 KB)' })
  expect(link.getAttribute('href')).toBe('http://localhost:3001/support/attachments/7')
})

test('a message without an answer stays visible and is sent again with the same key', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  const log = await claim()
  server.failNext = 'messages'
  await userEvent.type(screen.getByLabelText('Message to Ayşe Demo'), 'Yes{Enter}')
  expect(await within(log).findByText('The server did not confirm this message.')).toBeTruthy()
  await userEvent.click(within(log).getByRole('button', { name: 'Send again' }))
  expect(await within(log).findByText(/^You ·/)).toBeTruthy()
  const keys = server.fetch.mock.calls.filter(([url, init]) => url.endsWith('/messages') && init?.method === 'POST').map(([, init]) => JSON.parse(init.body).clientMessageId)
  expect(keys).toHaveLength(2)
  expect(keys[0]).toBe(keys[1])
  expect(textsIn(log)).toEqual(['Yes'])
})

test('a message in another conversation is counted, and each draft stays with its conversation', async () => {
  server.wait(1, 'Ayşe Demo')
  server.wait(2, 'Mehmet Demo')
  render(<App />)
  await claim('Ayşe Demo')
  await userEvent.type(screen.getByLabelText('Message to Ayşe Demo'), 'Half a sentence')
  await claim('Mehmet Demo')
  expect(screen.getByLabelText('Message to Mehmet Demo').value).toBe('')
  customerWrites(1, { body: 'Are you there?' })
  const mine = screen.getByRole('region', { name: 'My conversations' })
  await userEvent.click(within(mine).getByRole('button', { name: /Ayşe Demo.*1 new/ }))
  expect(within(mine).queryByText('1 new')).toBeNull()
  expect(screen.getByLabelText('Message to Ayşe Demo').value).toBe('Half a sentence')
})

test('closing asks first, then nobody can write any more', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  await claim()
  await userEvent.click(screen.getByRole('button', { name: 'Close conversation' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it open' }))
  expect(server.conversations[0].status).toBe('active')
  await userEvent.click(screen.getByRole('button', { name: 'Yes, close' }))
  expect(await screen.findByText('This conversation is closed.')).toBeTruthy()
  expect(screen.queryByLabelText('Message to Ayşe Demo')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Remove from my list' }))
  expect(screen.getByText('Claim a conversation to start.')).toBeTruthy()
})

test('when the customer leaves, the agent sees it at once', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  await claim()
  act(() => server.emit({ type: 'conversation.closed', conversationId: 1 }))
  expect(screen.getByText('This conversation is closed.')).toBeTruthy()
})
