import {
  GatewayError,
  GatewayNotConfiguredError,
} from "@workspace/gateway-client/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

/** What the gateway said when it refused, for the staff member to act on. */
const refusalReason = (error: GatewayError) => {
  const body = error.message.slice(error.message.indexOf("{"));
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "error" in parsed &&
      typeof parsed.error === "object" &&
      parsed.error !== null &&
      "message" in parsed.error &&
      typeof parsed.error.message === "string"
    ) {
      return parsed.error.message;
    }
  } catch {
    // not JSON: the status alone decides
  }
  return undefined;
};

/**
 * Runs a call to the gateway and turns its refusal into an answer staff can
 * act on: the gateway's own words for what it will not accept.
 */
export const viaGateway = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof GatewayNotConfiguredError) {
      throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
        code: "error.general",
      });
    }
    if (!(error instanceof GatewayError)) {
      throw error;
    }
    if (error.status === HttpStatusCode.CONFLICT) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "admin:providers.accounts.error.exists",
      });
    }
    if (error.status === HttpStatusCode.NOT_FOUND) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.notFound",
      });
    }
    if (
      error.status === HttpStatusCode.BAD_REQUEST ||
      error.status === HttpStatusCode.FORBIDDEN
    ) {
      // its own checks: a name it does not know, an address it will not call
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "admin:providers.accounts.error.refused",
        message: refusalReason(error),
      });
    }
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "error.general",
    });
  }
};
