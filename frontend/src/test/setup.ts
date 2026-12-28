import "@testing-library/jest-dom";
import { afterEach } from "vitest";

// The side panel remembers its open tab per session; keep tests independent.
afterEach(() => window.sessionStorage.clear());
