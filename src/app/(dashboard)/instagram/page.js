"use client";

import { useState } from "react";
import { BarChart3, CalendarClock, Heart, MessageCircle, RefreshCw, Send, Users } from "lucide-react";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { formatDateTime, titleCase } from "@/lib/format";
import { useAuth } from "@/components/AuthProvider";
import {
  EmptyState,
  ErrorAlert,
  LoadingRows,
  PageHeader,
  SectionCard,
  StatCard,
  StatGrid,
  StatusBadge,
} from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

/** Instagram: schedule posts and see how the account is doing. */

const TONE = { scheduled: "amber", publishing: "amber", published: "green", failed: "red", cancelled: "zinc" };
const BLANK = { mediaType: "image", mediaUrl: "", caption: "", publishAt: "" };
const number = (value) => (value === null || value === undefined ? "—" : value.toLocaleString());

function Report({ accountId }) {
  const resource = useResource(`/api/instagram/report?accountId=${accountId}`);
  const report = resource.data?.report;
  if (resource.error) return <ErrorAlert error={resource.error} />;
  if (!report) return <LoadingRows rows={3} />;

  return (
    <div className="space-y-4">
      <StatGrid>
        <StatCard label="Followers" value={number(report.followers)} icon={Users} />
        <StatCard
          label="Reach"
          value={number(report.insights?.reach)}
          icon={BarChart3}
          hint={report.insights ? `Last ${report.days} days` : "Needs the insights permission"}
        />
        <StatCard label="DMs received" value={number(report.activity.received)} icon={MessageCircle} hint={`Last ${report.days} days`} />
        <StatCard
          label="Replies sent"
          value={number(report.activity.replies)}
          icon={Send}
          hint={`${report.activity.commentReplies} from comments`}
        />
      </StatGrid>

      <ErrorAlert error={report.errors.length ? { message: report.errors.join(" · ") } : null} />

      <SectionCard title="Recent posts" description={`${number(report.posts)} on this account`}>
        {report.media.length === 0 ? (
          <EmptyState icon={BarChart3} title="No posts to show" />
        ) : (
          <ul className="divide-y [contain:inline-size]">
            {report.media.map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-2 text-sm">
                <a href={item.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:underline">
                  {item.caption || titleCase(item.type)}
                </a>
                <span className="text-xs text-muted-foreground">{formatDateTime(item.at)}</span>
                <span className="flex items-center gap-1 tabular-nums">
                  <Heart className="size-3.5" aria-label="Likes" />
                  {number(item.likes)}
                </span>
                <span className="flex items-center gap-1 tabular-nums">
                  <MessageCircle className="size-3.5" aria-label="Comments" />
                  {number(item.comments)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

export default function InstagramPage() {
  const { user } = useAuth();
  const isAdmin = ["OWNER", "ADMIN"].includes(user?.role);
  const accounts = useResource("/api/instagram/accounts");
  const posts = useResource("/api/instagram/posts", { refreshMs: 15_000 });
  const [selected, setSelected] = useState(null);
  const [draft, setDraft] = useState(BLANK);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const connected = (accounts.data?.accounts ?? []).filter((account) => account.status === "connected");
  const accountId = selected ?? connected[0]?.id ?? null;

  async function run(task) {
    setBusy(true);
    setError(null);
    try {
      await task();
      posts.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    const when = draft.publishAt
      ? `on ${new Date(draft.publishAt).toLocaleString()}`
      : "now";
    // A published post is public and cannot be withdrawn from here.
    if (!window.confirm(`Publish this to Instagram ${when}?`)) return;
    run(async () => {
      await api.post("/api/instagram/posts", {
        ...draft,
        accountId,
        publishAt: draft.publishAt ? new Date(draft.publishAt).toISOString() : undefined,
      });
      setDraft(BLANK);
    });
  }

  if (accounts.data && connected.length === 0) {
    return (
      <div className="space-y-5">
        <PageHeader title="Instagram" description="Schedule posts and see how the account is doing." />
        <EmptyState title="No Instagram account connected" description="Connect one in Settings first." />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Instagram"
        description="Schedule posts and see how the account is doing."
        actions={
          connected.length > 1 ? (
            <Select value={accountId ?? ""} onValueChange={setSelected}>
              <SelectTrigger aria-label="Account" className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {connected.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    @{account.username}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null
        }
      />
      <ErrorAlert error={error ?? accounts.error ?? posts.error} />

      {accountId ? <Report key={accountId} accountId={accountId} /> : <LoadingRows rows={3} />}

      {isAdmin ? (
        <SectionCard title="New post" description="Meta downloads the file from your link, so it must be public.">
          <form onSubmit={submit} className="space-y-3">
            <div className="flex flex-wrap gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="post-type">Type</Label>
                <Select value={draft.mediaType} onValueChange={(mediaType) => setDraft({ ...draft, mediaType })}>
                  <SelectTrigger id="post-type" className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="image">Image</SelectItem>
                    <SelectItem value="reel">Reel</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-60 flex-1 space-y-1.5">
                <Label htmlFor="post-url">{draft.mediaType === "reel" ? "Video link (MP4)" : "Image link (JPEG)"}</Label>
                <Input
                  id="post-url"
                  type="url"
                  required
                  placeholder="https://"
                  value={draft.mediaUrl}
                  onChange={(event) => setDraft({ ...draft, mediaUrl: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="post-at">When (empty = now)</Label>
                <Input
                  id="post-at"
                  type="datetime-local"
                  value={draft.publishAt}
                  onChange={(event) => setDraft({ ...draft, publishAt: event.target.value })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="post-caption">Caption</Label>
              <Textarea
                id="post-caption"
                maxLength={2200}
                value={draft.caption}
                onChange={(event) => setDraft({ ...draft, caption: event.target.value })}
              />
            </div>
            <Button type="submit" disabled={busy || !accountId}>
              <CalendarClock />
              {draft.publishAt ? "Schedule" : "Publish now"}
            </Button>
          </form>
        </SectionCard>
      ) : null}

      <SectionCard
        title="Posts"
        description="Scheduled and published from this desk"
        action={
          <Button variant="ghost" size="icon-sm" aria-label="Refresh" onClick={posts.reload}>
            <RefreshCw />
          </Button>
        }
      >
        {(posts.data?.posts ?? []).length === 0 ? (
          <EmptyState icon={CalendarClock} title="Nothing scheduled yet" />
        ) : (
          <ul className="divide-y [contain:inline-size]">
            {posts.data.posts.map((post) => (
              <li key={post.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate">{post.caption || titleCase(post.mediaType)}</p>
                  <p className="text-xs text-muted-foreground">
                    @{post.instagramAccount?.username} · {formatDateTime(post.publishAt)}
                  </p>
                  {post.error ? <p className="text-xs text-rose-700 dark:text-rose-300">{post.error}</p> : null}
                </div>
                <StatusBadge tone={TONE[post.status] ?? "zinc"}>{titleCase(post.status)}</StatusBadge>
                {isAdmin && post.status === "scheduled" ? (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => api.del(`/api/instagram/posts/${post.id}`))}>
                    Cancel
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
