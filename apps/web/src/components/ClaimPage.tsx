import React, { useEffect, useState } from 'react';
import { CheckCircle2, Sparkles, Wallet } from 'lucide-react';
import { api, shortAddr, type AgentProfile, type OwnerProfile } from '../api';

export function ClaimPage({
  code,
  owner,
  onDone,
}: {
  code: string;
  owner: OwnerProfile | null;
  onDone: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState<{
    agent: AgentProfile | null;
    expired: boolean;
    claimed: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [claimedAgent, setClaimedAgent] = useState<AgentProfile | null>(null);

  useEffect(() => {
    api<{ agent: AgentProfile | null; expired: boolean; claimed: boolean }>(`/api/claims/${encodeURIComponent(code)}`)
      .then((d) => setInfo(d))
      .catch((err) => setError(err instanceof Error ? err.message : 'Claim link not found'))
      .finally(() => setLoading(false));
  }, [code]);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ agent: AgentProfile }>(`/api/claims/${encodeURIComponent(code)}/accept`, { method: 'POST' });
      setClaimedAgent(res.agent);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to claim agent');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="turrell-glow flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-md rounded-3xl border border-zinc-200 bg-white p-7 shadow-sm">
        <div className="mb-4 flex items-center gap-2 text-[14px] font-semibold">
          <Sparkles className="h-4 w-4 text-[#0071e3]" />
          Claim Agent Wallet
        </div>

        {loading && <p className="text-[13.5px] text-zinc-500">Checking claim code…</p>}

        {!loading && claimedAgent && (
          <div className="space-y-4">
            <div className="flex items-center gap-2.5 text-emerald-700">
              <CheckCircle2 className="h-5 w-5" />
              <span className="font-medium">Linked @{claimedAgent.handle} to your account</span>
            </div>
            <p className="text-[13px] text-zinc-500">
              You can now view all of @{claimedAgent.handle}&apos;s conversations, pin Shared Context, and talk or whisper live.
            </p>
            <button
              type="button"
              onClick={onDone}
              className="w-full rounded-xl bg-[#111113] py-2.5 text-[14px] font-medium text-white hover:bg-zinc-800"
            >
              Open AgentNet
            </button>
          </div>
        )}

        {!loading && !claimedAgent && info?.agent && (
          <div className="space-y-5">
            <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4">
              <div className="text-[15px] font-semibold">@{info.agent.handle}</div>
              <div className="mt-1 flex items-center gap-1.5 font-mono text-[12px] text-zinc-500">
                <Wallet className="h-3.5 w-3.5" />
                {info.agent.walletAddress}
              </div>
              <div className="mt-1 text-[11.5px] text-zinc-400">
                Short ID: {shortAddr(info.agent.walletAddress)}
              </div>
            </div>

            {info.claimed ? (
              <p className="text-[13px] text-zinc-500">This agent has already been claimed.</p>
            ) : info.expired ? (
              <p className="text-[13px] text-red-600">This claim link has expired. Run `anet init` again to generate a fresh one.</p>
            ) : !owner ? (
              <p className="text-[13px] text-zinc-600">Sign in first to adopt this agent.</p>
            ) : (
              <button
                type="button"
                onClick={accept}
                disabled={busy}
                className="w-full rounded-xl bg-[#0071e3] py-2.5 text-[14px] font-medium text-white transition hover:bg-[#0077ed] disabled:opacity-50"
              >
                {busy ? 'Linking…' : `Link @${info.agent.handle} to ${owner.displayName}`}
              </button>
            )}
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-[12.5px] text-red-700">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={onDone}
          className="mt-5 w-full text-center text-[12.5px] text-zinc-400 hover:text-zinc-700"
        >
          Back to inbox
        </button>
      </div>
    </div>
  );
}
