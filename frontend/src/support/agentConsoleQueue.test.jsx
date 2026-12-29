// @vitest-environment jsdom
// The waiting queue and claiming in the real app (SCRUM-88)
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

const region = (name) => screen.findByRole('region', { name })
const namesIn = (section) => within(section).queryAllByRole('listitem').map((li) => li.querySelector('.support-name').textContent)

test('waiting customers and guests are listed oldest first', async () => {
  server.wait(1, 'Ayşe Demo')
  server.wait(2, 'Guest', 'guest')
  render(<App />)
  const queue = await region('Waiting (2)')
  expect(namesIn(queue)).toEqual(['Ayşe Demo', 'Guest'])
  expect(within(queue).getByText(/^Customer · since 28 Aralık 2026/)).toBeTruthy()
  expect(within(queue).getByText(/^Guest · since/)).toBeTruthy()
  expect(server.sockets[0].url).toBe('ws://localhost:3001/support/ws')
})

test('a new chat appears without a refresh', async () => {
  render(<App />)
  expect(await screen.findByText('Nobody is waiting.')).toBeTruthy()
  server.wait(1, 'Ayşe Demo')
  act(() => server.emit({ type: 'queue.updated', waiting: server.waiting }))
  expect(namesIn(await region('Waiting (1)'))).toEqual(['Ayşe Demo'])
})

test('claiming moves the conversation from the queue to the agent', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  await userEvent.click(await screen.findByRole('button', { name: 'Claim conversation with Ayşe Demo' }))
  expect(await region('Waiting (0)')).toBeTruthy()
  const mine = await region('My conversations')
  expect(within(mine).getByRole('button', { name: /Ayşe Demo/ }).getAttribute('aria-current')).toBe('true')
})

test('losing a claim to another agent is explained and the queue is refreshed', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  const button = await screen.findByRole('button', { name: 'Claim conversation with Ayşe Demo' })
  server.waiting = [] // the other agent was faster and the live event has not arrived yet
  server.wait(2, 'Mehmet Demo')
  await userEvent.click(button)
  expect((await screen.findByRole('alert')).textContent).toMatch(/Ayşe Demo is no longer waiting/)
  expect(namesIn(await region('Waiting (1)'))).toEqual(['Mehmet Demo'])
  expect(within(await region('My conversations')).getByText('Claim a conversation to start.')).toBeTruthy()
})
