import { useEffect, useState } from "react";
import { authApi } from "../lib/api";
import { useDebouncedValue } from "./index";

/**
 * Debounced user lookup with request cancellation, so fast typing never
 * renders stale results.
 */
export default function useUserSearch(query, { minLength = 2, enabled = true } = {}) {
  const debounced = useDebouncedValue(query.trim(), 260);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    // An empty term would hit /auth/search/ with no path segment (404), and
    // callers that filter a local list don't need the directory at all.
    if (!enabled || !debounced || debounced.length < minLength) {
      setResults([]);
      setLoading(false);
      setError("");
      return undefined;
    }

    const controller = new AbortController();
    setLoading(true);
    setError("");

    authApi
      .searchUsers(debounced, { signal: controller.signal })
      .then((data) => {
        setResults(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch((err) => {
        if (err.name === "AbortError") return;
        setError(err.message || "Search failed");
        setResults([]);
        setLoading(false);
      });

    return () => controller.abort();
  }, [debounced, minLength, enabled]);

  return { results, loading, error, term: debounced };
}
