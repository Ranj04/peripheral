import { Badge, Button, Input, Card, Empty } from "@/components";
import { useTranscriptSearch, parseSnippet } from "@/features/archive";
import { useHistory } from "@/hooks";
import { PageLayout } from "@/layouts";
import {
  AlertTriangleIcon,
  MessageCircleIcon,
  Search,
  SearchXIcon,
} from "lucide-react";
import moment from "moment";
import { useNavigate } from "react-router-dom";

// Render an FTS snippet, highlighting matched terms. Segments come from
// parseSnippet, so no HTML from the transcript is ever interpreted.
const Snippet = ({ snippet }: { snippet: string }) => (
  <p className="line-clamp-2 text-xs text-muted-foreground">
    {parseSnippet(snippet).map((segment, index) =>
      segment.match ? (
        <mark
          key={index}
          className="bg-primary/20 text-foreground rounded-[2px] px-0.5"
        >
          {segment.text}
        </mark>
      ) : (
        <span key={index}>{segment.text}</span>
      )
    )}
  </p>
);

const Dashboard = () => {
  const conversations = useHistory();
  const search = useTranscriptSearch();
  const navigate = useNavigate();
  // Group conversations by date
  const groupedConversations = conversations.conversations.reduce(
    (acc, doc) => {
      const dateKey = moment(doc.updatedAt).format("YYYY-MM-DD");
      if (!acc[dateKey]) {
        acc[dateKey] = [];
      }
      acc[dateKey].push(doc);
      return acc;
    },
    {} as Record<string, typeof conversations.conversations>
  );

  // Sort dates in descending order (most recent first)
  const sortedDates = Object.keys(groupedConversations).sort((a, b) =>
    moment(b).diff(moment(a))
  );

  return (
    <PageLayout
      title="All conversations"
      description="View all your conversations"
    >
      <>
        {conversations.conversations.length === 0 ? (
          <Empty
            isLoading={conversations.isLoading}
            icon={MessageCircleIcon}
            title="No conversations found"
            description="Start a new conversation to get started"
          />
        ) : (
          <div className="flex flex-col gap-6 pb-8">
            <div className="relative mb-4 w-1/3">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="text"
                placeholder="Search transcripts..."
                className="pl-9 focus-visible:ring-0 focus-visible:ring-offset-0"
                value={search.query}
                onChange={(e) => search.setQuery(e.target.value)}
              />
            </div>
            {search.isActive ? (
              search.error !== null ? (
                <div className="flex flex-col items-center gap-2">
                  <Empty
                    icon={AlertTriangleIcon}
                    title="Search failed"
                    description={search.error}
                  />
                  <Button variant="outline" size="sm" onClick={search.retry}>
                    Try again
                  </Button>
                </div>
              ) : search.results.length === 0 ? (
                <Empty
                  isLoading={search.isSearching}
                  icon={SearchXIcon}
                  title="No matches"
                  description="No transcript contains those words"
                />
              ) : (
                <div className="grid grid-cols-1 gap-3">
                  {search.results.map((result) => (
                    <Card
                      key={result.messageId ?? `title-${result.conversationId}`}
                      className="shadow-none select-none p-4 gap-1 group relative transition-all !bg-black/5 dark:!bg-white/5 hover:!border-primary/50 cursor-pointer"
                      onClick={() =>
                        navigate(
                          result.messageId === null
                            ? `/chats/view/${result.conversationId}`
                            : `/chats/view/${
                                result.conversationId
                              }?message=${encodeURIComponent(result.messageId)}`
                        )
                      }
                    >
                      <div className="flex items-center justify-between">
                        <p className="line-clamp-1 text-sm mr-8">
                          {result.conversationTitle}
                        </p>
                        <div className="flex items-center gap-1">
                          <Badge variant="outline" className="text-xs">
                            {result.role ?? "title"}
                          </Badge>
                          <Badge variant="outline" className="text-xs">
                            {moment(result.timestamp).format("MMM D, hh:mm A")}
                          </Badge>
                        </div>
                      </div>
                      <Snippet snippet={result.snippet} />
                    </Card>
                  ))}
                </div>
              )
            ) : (
              sortedDates.map((dateKey) => (
                <div key={dateKey} className="flex flex-col gap-3">
                  <p className="text-xs text-muted-foreground select-none font-medium">
                    {moment(dateKey).format("ddd, MMM D")}
                  </p>
                  <div className="grid grid-cols-1 gap-3">
                    {groupedConversations[dateKey].map((doc) => (
                      <Card
                        key={doc.id}
                        className="shadow-none select-none p-4 gap-0 group relative transition-all !bg-black/5 dark:!bg-white/5 hover:!border-primary/50 cursor-pointer"
                        onClick={() => navigate(`/chats/view/${doc.id}`)}
                      >
                        <div className="flex items-center justify-between">
                          <p className="line-clamp-1 text-sm mr-8">
                            {doc.title}
                          </p>
                          <div className="flex items-center gap-1">
                            <Badge variant="outline" className="text-xs">
                              {doc.messages.length} messages
                            </Badge>
                            <Badge variant="outline" className="text-xs">
                              {moment(doc.updatedAt).format("hh:mm A")}
                            </Badge>
                          </div>
                        </div>
                      </Card>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </>
    </PageLayout>
  );
};

export default Dashboard;
