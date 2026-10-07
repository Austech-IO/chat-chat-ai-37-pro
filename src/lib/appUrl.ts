// Public production URL used for all outbound links (emails, waitlist CTAs, share links, auth callbacks).
const getProductionAppUrl = (): string => {
  if (typeof window !== "undefined" && window.location.origin && !window.location.origin.includes("localhost")) {
    return window.location.origin;
  }
  return (
    (import.meta.env.VITE_APP_URL as string | undefined) ||
    "https://ais-dev-hzvo6dwr6nq6dto4kvlefj-497221795515.europe-west2.run.app"
  );
};

export const APP_URL = getProductionAppUrl();
export const appLink = (path = "/") => `${APP_URL.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
