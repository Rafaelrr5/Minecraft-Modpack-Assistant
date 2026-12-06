/**
 * Assistant screen (spec 0022, T-0022-10; capability spec 0017) — a guided conversation that drives
 * the app's own checks (resolve, conflicts, machine needs, build plan) from plain requests.
 *
 * Three rules shape this screen (spec 0022 FR-7 / AC-5):
 *  - **Say what leaves the computer before anything does.** The screen first shows which language
 *    model would be used, which company receives the conversation and by which route (an API key, or
 *    the user's own Claude Code / Codex sign-in — spec 0031), and the user must tick an
 *    acknowledgement and press Start. Reading that information sends nothing to any provider.
 *  - **No key is not an error.** Without a configured key the assistant still runs, asking structured
 *    questions instead (the same deterministic mode as `mpa assistant`), and says so.
 *  - **Writing stays a separate, explicit decision.** The assistant only ever plans a build; writing
 *    it into the instance asks for the on-screen Confirm card, never a typed "yes".
 */
import { useEffect, useState } from 'react';
import type { AssistantInfo, AssistantRunDetail, CapabilityResult, ModpackBrief } from '../../shared/ipc-contract.ts';
import { ConversationView, useConversation } from '../components/Conversation.tsx';
import { Outcome } from '../components/Outcome.tsx';
import { useWorkflow } from '../workflow.ts';

export interface AssistantScreenProps {
  readonly expert: boolean;
}

const LOADERS = ['neoforge', 'forge', 'fabric', 'quilt'];

export function AssistantScreen({ expert }: AssistantScreenProps): JSX.Element {
  const workflow = useWorkflow();
  const conversation = useConversation('assistant');
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [useModel, setUseModel] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  const [result, setResult] = useState<CapabilityResult<AssistantRunDetail> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [carried, setCarried] = useState(false);

  useEffect(() => {
    let alive = true;
    window.mpa
      .assistantInfo()
      .then((value) => {
        if (alive) setInfo(value);
      })
      .catch((cause: unknown) => {
        if (alive) setInfoError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const hasModel = info?.provider !== null && info?.provider !== undefined;
  const willUseModel = hasModel && useModel;
  const canStart = info !== null && !conversation.running && (!willUseModel || acknowledged);

  const begin = async (): Promise<void> => {
    setResult(null);
    setError(null);
    setCarried(false);
    try {
      const outcome = await conversation.start((sessionId) =>
        window.mpa.assistant({
          sessionId,
          expert,
          ...(workflow.instancePath.trim() !== '' ? { instancePath: workflow.instancePath.trim() } : {}),
          ...(hasModel && !useModel ? { noLlm: true } : {}),
        }),
      );
      if (outcome !== undefined) setResult(outcome);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const carry = (b: ModpackBrief): void => {
    workflow.set({
      minecraft: b.minecraftVersion.raw,
      ...(LOADERS.includes(b.loader.family) ? { loader: b.loader.family } : {}),
      briefTheme: b.theme,
      briefPlaystyle: b.playstyle ?? '',
    });
    setCarried(true);
  };

  const brief = result?.data?.brief;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Ask the assistant</h1>
        <p className="muted">
          Tell it what you want in your own words. It works out the pack with the app&apos;s own
          checks — what mods need, what clashes, what your machine needs — and plans a build. It
          only writes to your instance if you confirm on screen.
        </p>
      </header>

      {infoError !== null && (
        <Outcome tone="err" headline="Could not check the assistant setup." detail={<code>{infoError}</code>} />
      )}

      {info === null && infoError === null && <p className="muted">Checking the assistant setup…</p>}

      {info !== null && !conversation.running && (
        <section className="report">
          <h2>Before you start</h2>
          {hasModel ? (
            <>
              <p>
                This conversation can use <strong>{info.providerLabel}</strong>, an online language
                model, to understand what you ask.
              </p>
              <div className="notice">
                <p>
                  <strong>What leaves this computer if you use it:</strong>
                </p>
                <ul className="list">
                  {info.egress !== undefined && (
                    <li>
                      <strong>{info.egress}</strong>
                    </li>
                  )}
                  <li>
                    Everything you type here, and what the assistant finds out about your pack (the
                    brief, mod names and versions, check results), is sent to {info.providerLabel}.
                  </li>
                  {info.access === 'sign-in' ? (
                    <li>
                      {info.providerLabel} uses your own sign-in directly; this app never sees or
                      stores it. {info.providerLabel} is only asked to answer here — it is not given
                      your files or allowed to run anything.
                    </li>
                  ) : (
                    <li>Your key stays in this computer&apos;s settings and is never shown.</li>
                  )}
                  <li>Mod details are looked up on Modrinth, with or without the model.</li>
                  <li>
                    Facts about compatibility and conflicts always come from the app&apos;s own
                    checks, never from the model.
                  </li>
                </ul>
              </div>
              <label className="inline">
                <input type="radio" checked={useModel} onChange={() => setUseModel(true)} />
                Use {info.providerLabel}
              </label>
              <label className="inline">
                <input type="radio" checked={!useModel} onChange={() => setUseModel(false)} />
                Don&apos;t use a language model — answer guided questions instead
              </label>
              {useModel && (
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                  />
                  I understand what is sent to {info.providerLabel}
                </label>
              )}
            </>
          ) : (
            <div className="notice">
              <p>
                <strong>No language model is set up.</strong> The assistant still works: it asks you
                guided questions and uses the app&apos;s own checks, and nothing you type leaves this
                computer. Mod details are still looked up on Modrinth.
              </p>
              <p className="muted small-note">
                To use a language model, sign in to Claude Code or Codex with your own account, or add
                a key to this computer&apos;s settings, then reopen the app — or use the structured
                screens (Discover, Resolve) directly.
              </p>
              {expert && <p className="muted small-note">{info.note}</p>}
            </div>
          )}
          <p className="hint">
            {workflow.instancePath.trim() !== ''
              ? `Builds are planned for ${workflow.instancePath.trim()} (set on Resolve).`
              : 'No instance folder set, so the assistant can check a pack but not plan a build. Set one on Resolve to plan a build.'}
          </p>
          <div className="actions">
            <button className="btn" disabled={!canStart} onClick={() => void begin()}>
              {willUseModel
                ? `Start with ${info.providerLabel ?? 'the model'}`
                : 'Start without a language model'}
            </button>
          </div>
          {willUseModel && !acknowledged && (
            <p className="hint">Tick the box above first — nothing is sent until you start.</p>
          )}
        </section>
      )}

      {(conversation.running || conversation.turns.length > 0) && (
        <ConversationView
          conversation={conversation}
          placeholder='For example: "a light tech pack for 1.21.1 on NeoForge" — or "why?" after a step'
        />
      )}

      {error !== null && (
        <Outcome tone="err" headline="The conversation could not run." detail={<code>{error}</code>} />
      )}

      {result !== null && (
        <Outcome
          tone={result.data?.cancelled === true ? 'warn' : 'ok'}
          headline={
            result.data?.cancelled === true
              ? 'Conversation closed.'
              : result.data?.confirmedApply === true
                ? 'Conversation ended. You confirmed a build, and it was written to your instance.'
                : 'Conversation ended. Nothing was written to your instance.'
          }
          detail={
            brief !== undefined && !carried ? (
              <>
                <p>
                  The conversation produced a brief: {brief.theme}, Minecraft {brief.minecraftVersion.raw} on{' '}
                  {brief.loader.family}.
                </p>
                <div className="actions">
                  <button className="btn ghost" onClick={() => carry(brief)}>
                    Use this brief in Resolve
                  </button>
                </div>
              </>
            ) : carried ? (
              'Resolve now uses this version and loader, and can suggest mods that fit the brief.'
            ) : undefined
          }
          {...(carried ? { nextCapabilityId: 'resolve' } : {})}
        />
      )}

      {expert && result !== null && (
        <p className="muted small-note">
          Mode: {result.data?.mode === 'llm' ? 'language model' : 'guided questions (no model)'}
        </p>
      )}
    </div>
  );
}
