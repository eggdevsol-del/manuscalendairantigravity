import { useEffect } from "react";
import { useRoute } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { activateWaitingSWForPublicPage } from "@/lib/pwa";
import { landingFor } from "../design/primitives";
import { Button, Card, FlowScreen, StatusLine, TopBar } from "../flow";
import { ArtistPage } from "../flow/public";

/**
 * An artist's public page: /:slug (the hub), and /book/:slug and /start/:slug, which open the request
 * straight away. Anyone can see it; signing in only changes who the request is sent as.
 */
export default function PublicArtist({ hub = false }: { hub?: boolean }) {
  const [, bookingParams] = useRoute("/book/:slug");
  const [, startParams] = useRoute("/start/:slug");
  const [, hubParams] = useRoute("/:slug");
  const params = bookingParams || startParams || hubParams;
  const slug = params?.slug || "";
  const profile = trpc.feed.getPublicArtistProfile.useQuery(
    { slug },
    { enabled: !!slug, retry: false }
  );
  useEffect(() => {
    activateWaitingSWForPublicPage();
  }, []);
  const { user: viewer } = useAuth();
  const artist = profile.data;

  if (artist)
    return (
      <ArtistPage
        key={artist.id}
        artist={artist}
        viewer={viewer}
        slug={slug}
        openRequest={!hub}
      />
    );

  // An unknown, renamed-away or closed link says the page is unavailable (the server answers the same
  // for each, so nothing is given away); any other failure keeps the retry.
  const missing =
    !profile.isLoading &&
    (!profile.error || profile.error.data?.code === "NOT_FOUND");
  return (
    <FlowScreen name="artist-page" className="pa-page">
      <TopBar
        left={
          viewer ? (
            <Button small icon="back" href={landingFor(viewer.role)}>
              {viewer.role === "client" ? "My booking" : "Home"}
            </Button>
          ) : null
        }
        right={
          viewer ? null : (
            <Button small href="/login">
              Sign in
            </Button>
          )
        }
      />
      {profile.isLoading ? (
        <Card className="pa-state" aria-busy="true">
          <p className="tf-sub" role="status">
            Loading your artist’s page…
          </p>
        </Card>
      ) : missing ? (
        <Card className="pa-state">
          <h1 className="tf-h">This booking page is unavailable</h1>
          <p className="tf-sub">
            This artist’s booking page is unavailable. Check the link with your
            artist.
          </p>
        </Card>
      ) : (
        <Card className="pa-state" role="alert">
          <StatusLine tone="attention">This page didn’t load</StatusLine>
          <p className="tf-sub">Check your connection, then try again.</p>
          <div>
            <Button small onClick={() => void profile.refetch()}>
              Try again
            </Button>
          </div>
        </Card>
      )}
    </FlowScreen>
  );
}
