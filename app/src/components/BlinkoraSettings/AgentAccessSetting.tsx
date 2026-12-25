import { useEffect, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { Button, Checkbox, Input, Select, SelectItem } from '@heroui/react'
import { useTranslation } from 'react-i18next'
import { api } from '@/lib/trpc'
import { localizeErrorMessage } from '@/lib/errorMessage'
import type { AgentGrant, ApiAgentToken } from '@/lib/trpcContract'
import { RootStore } from '@/store'
import { WorkspaceStore } from '@/store/workspace'
import { DialogStore } from '@/store/module/Dialog'
import { ToastPlugin } from '@/store/module/Toast/Toast'
import { CollapsibleCard } from '../Common/CollapsibleCard'
import { Copy } from '../Common/Copy'
import { Icon } from '../Common/Iconify/icons'
import { showTipsDialog } from '../Common/TipsDialog'
import { DialogStandaloneStore } from '@/store/module/DialogStandalone'
import { Item } from './Item'
import { buildWorkspaceTokenGuide } from './agentGuide'

function TokenName({ initial, names, save }: {
  initial?: string
  names: string[]
  save: (name: string) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(initial || '')
  const [busy, setBusy] = useState(false)
  const duplicate = names.includes(name.trim())
  return <>
    <Input autoFocus label={t('agent-name')} labelPlacement="outside" variant="bordered"
      maxLength={64} value={name} onValueChange={setName} isInvalid={duplicate}
      errorMessage={duplicate ? t('agent-duplicate') : undefined} />
    {!initial && <div className="text-sm text-default-500">{t('agent-empty')}</div>}
    <div className="flex w-full mt-2">
      <Button className="ml-auto" color="primary" isLoading={busy} isDisabled={!name.trim() || duplicate}
        onPress={async () => {
          setBusy(true)
          const ok = await save(name.trim())
          setBusy(false)
          if (ok) DialogStore.close()
        }}>{t(initial ? 'save' : 'create')}</Button>
    </div>
  </>
}

const CheckAccess = observer(({ token }: { token: ApiAgentToken }) => {
  const { t } = useTranslation()
  const spaces = RootStore.Get(WorkspaceStore).workspaceList
  const [id, setId] = useState(String(spaces[0]?.id ?? ''))
  const [operation, setOperation] = useState('read')
  const grant = token.grants.find(g => String(g.workspaceId) === id)
  const allowed = grant && (operation === 'read' || grant.access === 'write')
  return <>
    <Select size="sm" label={t('workspace')} selectedKeys={[id]} disallowEmptySelection
      onChange={e => setId(e.target.value)}>
      {spaces.map(w => <SelectItem key={String(w.id)}>{w.name}</SelectItem>)}
    </Select>
    <Select size="sm" label={t('agent-operation')} selectedKeys={[operation]} disallowEmptySelection
      onChange={e => setOperation(e.target.value)}>
      <SelectItem key="read">{t('agent-read-note')}</SelectItem>
      <SelectItem key="write">{t('agent-write-note')}</SelectItem>
    </Select>
    <div className={allowed ? 'text-success' : 'text-danger'}>
      {t(allowed ? 'agent-allow' : 'agent-deny')} · {token.name} · {t(grant ? 'agent-' + grant.access : 'agent-none')}
    </div>
    <div className="text-sm text-default-500">{t('agent-preview')}</div>
  </>
})

export const AgentAccessSetting = observer(() => {
  const { t } = useTranslation()
  const store = RootStore.Get(WorkspaceStore)
  const [tokens, setTokens] = useState<ApiAgentToken[]>([])
  const [selected, setSelected] = useState<number>()
  const [busy, setBusy] = useState(true)
  const token = tokens.find(k => k.id === selected) ?? tokens[0]
  const report = (error: unknown) => RootStore.Get(ToastPlugin).error(localizeErrorMessage(error))

  useEffect(() => {
    let active = true
    store.list.call()
    api.agentTokens.list.query().then(items => {
      if (active) setTokens(items.filter(k => !k.revokedAt && (!k.expiresAt || Date.parse(k.expiresAt) > Date.now())))
    }).catch(report).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [store])

  const change = async (request: Promise<ApiAgentToken>) => {
    setBusy(true)
    try {
      const next = await request
      setTokens(prev => {
        if (next.revokedAt) return prev.filter(k => k.id !== next.id)
        if (!prev.some(k => k.id === next.id)) return [next, ...prev]
        return prev.map(k => k.id === next.id ? next : k)
      })
      setSelected(next.revokedAt ? undefined : next.id)
      return true
    } catch (error) {
      report(error)
      return false
    } finally {
      setBusy(false)
    }
  }

  const editName = (item?: ApiAgentToken) => DialogStore.show({
    title: t(item ? 'rename' : 'agent-new'),
    content: <TokenName initial={item?.name} names={tokens.filter(k => k.id !== item?.id).map(k => k.name)}
      save={name => change(item ? api.agentTokens.update.mutate({ id: item.id, name })
        : api.agentTokens.create.mutate({ name }))} />
  })

  const confirmAction = (action: 'rotate' | 'revoke') => showTipsDialog({
    title: t('agent-' + action),
    size: 'sm',
    content: <>{token.name} · {t('agent-' + action + '-tip')}</>,
    onConfirm: () => {
      RootStore.Get(DialogStandaloneStore).close()
      void change(api.agentTokens[action].mutate({ id: token.id }))
    }
  })

  const grantAccess = (workspaceId: number, access: AgentGrant['access'] | 'none') =>
    change(api.agentTokens.update.mutate({ id: token.id, workspaceId, access }))

  const guide = token?.token ? buildWorkspaceTokenGuide(token) : ''
  return <CollapsibleCard icon="tabler:robot" title={t('agent-access')}>
    <Item type="col" leftContent={
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-col gap-1">
          <div>{t('agent-tokens')}</div>
          <div className="text-xs text-default-500 font-normal">{t(token ? 'agent-hint' : 'agent-empty')}</div>
        </div>
        <div className="flex w-full items-center gap-2 md:w-auto">
          {token && <Select size="sm" className="min-w-0 flex-1 md:w-[220px]" aria-label={t('agent-tokens')}
            disallowEmptySelection isDisabled={busy} selectedKeys={[String(token.id)]}
            onChange={e => setSelected(Number(e.target.value))}>
            {tokens.map(k => <SelectItem key={String(k.id)}>
              {tokens.some(other => other.id !== k.id && other.name === k.name) ? `${k.name} (#${k.id})` : k.name}
            </SelectItem>)}
          </Select>}
          <Button
            size="sm"
            variant="flat"
            startContent={<Icon icon="mdi:plus" width="16" height="16" />}
            isDisabled={busy}
            onPress={() => editName()}
          >
            {t('agent-new')}
          </Button>
        </div>
      </div>
    } rightContent={token && <>
      <div className="rounded-md border border-default-200 bg-default-50 px-3 divide-y divide-default-200">
        {store.workspaceList.map(w => {
          const grant = token.grants.find(g => g.workspaceId === w.id)
          return <Item key={w.id} className="min-h-12 items-center gap-2"
            leftContent={<div className="flex items-center">
              <Checkbox size="sm" isSelected={!!grant} isDisabled={busy}
                onValueChange={checked => grantAccess(w.id, checked ? 'read' : 'none')}>{w.name}</Checkbox>
            </div>}
            rightContent={grant && <Select size="sm" className="w-28" aria-label={w.name}
              selectedKeys={[grant.access]} isDisabled={busy} disallowEmptySelection
              onChange={e => grantAccess(w.id, e.target.value === 'write' ? 'write' : 'read')}>
              <SelectItem key="read">{t('agent-read')}</SelectItem>
              <SelectItem key="write">{t('agent-write')}</SelectItem>
            </Select>} />
        })}
      </div>
      <div className="flex flex-wrap items-center gap-1 py-2">
        <span className="mr-auto text-xs text-default-500">
          {token.token && <code className="mr-2">bkws_••••{token.token.slice(-4)}</code>}
          {t('agent-count', { total: token.grants.length })}
        </span>
        <Button size="sm" variant="light" isDisabled={busy} onPress={() => editName(token)}>{t('rename')}</Button>
        <Button size="sm" variant="light" isDisabled={busy}
          onPress={() => confirmAction('rotate')}>{t('agent-rotate')}</Button>
        <Button size="sm" variant="light" isDisabled={busy} onPress={() => DialogStore.show({
          title: t('agent-check'), content: <CheckAccess token={token} />
        })}>{t('agent-check')}</Button>
        <Button size="sm" color="danger" variant="light" isDisabled={busy}
          onPress={() => confirmAction('revoke')}>{t('agent-revoke')}</Button>
      </div>
      <div className="rounded-md border border-default-200 bg-default-50 p-3">
        <div className="mb-2 flex items-center justify-between gap-3">
          <div className="text-sm font-medium">{t('agent-guide')}</div>
          {guide && <Copy size={20} content={guide} />}
        </div>
        <pre className="whitespace-pre-wrap break-words text-xs leading-5 text-default-700">{guide || t('agent-missing')}</pre>
      </div>
    </>} />
  </CollapsibleCard>
})
