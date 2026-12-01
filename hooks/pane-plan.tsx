// The plan under the goals on the Project tab: the file plan mode wrote, or a
// markdown file the person linked, shown as markdown and edited in place.
// Element table, data and callbacks only; the hooks in register.tsx do the work.
import type { ElementTable } from 'claude-code'

import type { PaneActions, PaneModel } from './pane'

// The rows the pane draws around the plan's field when it is edited: the header
// (5), the tabs and their rule (3), the gap under them (1), the back button and
// the path (3), the buttons under the field and their gap (2).
const EDITOR_CHROME_ROWS = 14

export function planSection(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button, Input, Markdown } = E
  const plan = m.board.plan
  const shown = m.planText !== null && plan !== null && m.planText.path === plan.path ? m.planText : null

  if (plan === null) {
    return (
      <Box flexDirection="column" marginTop={1}>
        <Text bold color="claude">
          Plan
        </Text>
        <Text dimColor>No plan yet. The plan Claude writes in plan mode shows here by itself, or link a markdown file:</Text>
        <Input
          key="plan-path"
          label="File"
          placeholder="~/path/to/plan.md, Enter links it"
          submitLabel="link"
          value={m.draft('plan-path', '')}
          onInput={text => act.draft('plan-path', text)}
          onSubmit={text => act.linkPlan(text)}
        />
      </Box>
    )
  }

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>
        <Text bold color="claude">
          Plan
        </Text>
        <Text dimColor>{plan.by === 'plan-mode' ? '  from plan mode' : '  linked by you'}</Text>
      </Text>
      <Text dimColor wrap="truncate-start">
        {plan.path}
      </Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
        <Button key="plan-edit" label="✎ Edit" plain onPress={() => act.editPlan()} />
        <Button key="plan-reload" label="↻ Reload" plain onPress={() => act.reloadPlan()} />
        <Button key="plan-unlink" label="Unlink" plain dimColor onPress={() => act.unlinkPlan()} />
      </Box>
      {shown === null ? <Text dimColor>Not read yet: Reload reads it.</Text> : null}
      {shown !== null && shown.error !== '' ? <Text color="warning">{`⚠ ${shown.error}`}</Text> : null}
      {shown !== null && shown.error === '' ? (
        <Box flexDirection="column" marginTop={1} borderStyle="round" borderDimColor paddingX={1}>
          {shown.text.trim() === '' ? <Text dimColor>The file is empty.</Text> : <Markdown text={shown.text} />}
        </Box>
      ) : null}
    </Box>
  )
}

export function planEditor(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button, Input } = E
  const plan = m.board.plan
  const text = m.planText !== null && plan !== null && m.planText.path === plan.path ? m.planText.text : ''

  return (
    <Box flexDirection="column">
      <Button key="plan-back" label="← Project" plain dimColor onPress={() => act.closePlan()} />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <Text bold>Editing the plan</Text>
        <Text dimColor wrap="truncate-start">
          {plan?.path ?? ''}
        </Text>
      </Box>
      <Input
        key="plan-text"
        label="Plan"
        rows={Math.max(1, m.rows - EDITOR_CHROME_ROWS)}
        submitLabel="save"
        value={m.draft('plan-text', text)}
        onInput={value => act.draft('plan-text', value)}
        onSubmit={value => act.savePlan(value)}
      />
      <Box flexDirection="row" columnGap={3} marginTop={1}>
        <Button key="plan-cancel" label="Cancel" plain dimColor onPress={() => act.closePlan()} />
      </Box>
    </Box>
  )
}
