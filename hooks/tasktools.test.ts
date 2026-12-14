import { expect, test } from 'claude-code/testing'

import { TASK_TOOLS_ENV, hasTaskTools, settingsWithTaskTools } from './tasktools'

test('the model has the task tools when TaskCreate is in its tool list; TaskStop alone is not them', () => {
  expect(hasTaskTools(['Bash', 'TaskCreate', 'TaskStop'])).toBe(true)
  expect(hasTaskTools(['Bash', 'TaskStop'])).toBe(false)
})

test('the variable goes into env; every other key, the order, the indent and the last newline stay', () => {
  expect(settingsWithTaskTools(null)).toEqual({ text: `{\n  "env": {\n    "${TASK_TOOLS_ENV}": "1"\n  }\n}\n` })
  expect(settingsWithTaskTools('{\n  "a": 1,\n  "env": {\n    "B": "x"\n  },\n  "z": true\n}\n')).toEqual({
    text: `{\n  "a": 1,\n  "env": {\n    "B": "x",\n    "${TASK_TOOLS_ENV}": "1"\n  },\n  "z": true\n}\n`,
  })
  expect(settingsWithTaskTools('{\n\t"a": 1\n}')).toEqual({ text: `{\n\t"a": 1,\n\t"env": {\n\t\t"${TASK_TOOLS_ENV}": "1"\n\t}\n}` })
  expect(settingsWithTaskTools('{}')).toEqual({ text: `{\n  "env": {\n    "${TASK_TOOLS_ENV}": "1"\n  }\n}` })
  expect(settingsWithTaskTools(`{"env":{"${TASK_TOOLS_ENV}":"0"}}`)).toEqual({ text: `{\n  "env": {\n    "${TASK_TOOLS_ENV}": "1"\n  }\n}` })
})

test('set already, nothing is written; a file that is not a JSON object, or whose env is not one, is refused', () => {
  expect(settingsWithTaskTools(`{"env":{"${TASK_TOOLS_ENV}":"1"}}`)).toEqual({ isOn: true })
  expect(settingsWithTaskTools('{ "a": 1, }')).toEqual({ refusal: 'it is not plain JSON' })
  expect(settingsWithTaskTools('[1]')).toEqual({ refusal: 'it does not hold a JSON object' })
  expect(settingsWithTaskTools('null')).toEqual({ refusal: 'it does not hold a JSON object' })
  expect(settingsWithTaskTools('{"env":"x"}')).toEqual({ refusal: 'its "env" is not an object' })
  expect(settingsWithTaskTools('{"env":[]}')).toEqual({ refusal: 'its "env" is not an object' })
})
