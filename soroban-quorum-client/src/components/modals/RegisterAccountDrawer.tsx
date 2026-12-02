import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useNodeStatus } from "../../context/NodeStatusContext";
import { useOperatorAuth } from "../../context/OperatorAuthContext";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { createApiClient } from "../../services/api";
import { ApiClientError, normalizeApiError } from "../../services/apiErrors";
import type {
  AuthDigestScheme,
  PublicRuntimeConfigDto,
  RegisterSmartAccountPayload,
  SmartAccountDto,
} from "../../types/api";
import { isValidContractId } from "../../utils/validation";
import { SlideOverDrawer } from "./SlideOverDrawer";

const DEFAULT_FALLBACK_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
const MAX_ACCOUNT_LABEL_LENGTH = 120;

export interface RegisterAccountClient {
  registerSmartAccount: (payload: RegisterSmartAccountPayload) => Promise<SmartAccountDto>;
  getPublicConfig?: () => Promise<PublicRuntimeConfigDto>;
}

export interface RegisterAccountDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  existingAccounts: readonly SmartAccountDto[];
  onRegistered: (registeredAccount: SmartAccountDto) => void;
  client?: RegisterAccountClient;
}

function isUnknownWasmSchemeError(error: unknown): boolean {
  if (!(error instanceof ApiClientError) || error.status !== 400) {
    return false;
  }
  return /KNOWN_AUTH_DIGEST_SCHEMES|authDigestSchemeOverride|unknown.*wasm/i.test(error.message);
}

export function RegisterAccountDrawer({
  isOpen,
  onClose,
  existingAccounts,
  onRegistered,
  client,
}: RegisterAccountDrawerProps) {
  const { isNodeDegraded } = useNodeStatus();
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const defaultAuthenticatedClient = useMemo(
    () =>
      createApiClient({
        getCredentials: () => ({
          token: tokenRef.current,
          actorLabel: actorLabelRef.current,
        }),
        onUnauthorized,
      }),
    [onUnauthorized],
  );

  const resolvedClient = client ?? defaultAuthenticatedClient;

  const [contractIdInput, setContractIdInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [serverNetworkPassphrase, setServerNetworkPassphrase] = useState(
    DEFAULT_FALLBACK_NETWORK_PASSPHRASE,
  );
  const [customNetworkPassphraseInput, setCustomNetworkPassphraseInput] = useState("");
  const [isPassphraseOverrideEnabled, setIsPassphraseOverrideEnabled] = useState(false);
  const [isSchemeOverrideRequired, setIsSchemeOverrideRequired] = useState(false);
  const [selectedDigestSchemeOverride, setSelectedDigestSchemeOverride] = useState<
    AuthDigestScheme | ""
  >("");

  const [contractIdValidationError, setContractIdValidationError] = useState<string | null>(null);
  const [labelValidationError, setLabelValidationError] = useState<string | null>(null);
  const [schemeValidationError, setSchemeValidationError] = useState<string | null>(null);
  const [submissionAlertMessage, setSubmissionAlertMessage] = useState<string | null>(null);
  const [duplicateMatchedAccount, setDuplicateMatchedAccount] = useState<SmartAccountDto | null>(
    null,
  );
  const [isUnauthorizedPromptVisible, setIsUnauthorizedPromptVisible] = useState(false);

  const contractIdInputId = useId();
  const contractIdHintId = useId();
  const contractIdErrorId = useId();
  const labelInputId = useId();
  const labelHintId = useId();
  const labelErrorId = useId();
  const customPassphraseInputId = useId();
  const schemeOverrideLegendId = useId();

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    let isEffectActive = true;
    const getConfig = resolvedClient.getPublicConfig;
    if (!getConfig) {
      return;
    }

    void getConfig()
      .then((runtimeConfig) => {
        if (isEffectActive && runtimeConfig.networkPassphrase) {
          setServerNetworkPassphrase(runtimeConfig.networkPassphrase);
        }
      })
      .catch(() => {
        // Retain fallback network passphrase if /v1/config probe is unavailable.
      });

    return () => {
      isEffectActive = false;
    };
  }, [isOpen, resolvedClient]);

  useEffect(() => {
    if (!isOpen) {
      setContractIdInput("");
      setLabelInput("");
      setCustomNetworkPassphraseInput("");
      setIsPassphraseOverrideEnabled(false);
      setIsSchemeOverrideRequired(false);
      setSelectedDigestSchemeOverride("");
      setContractIdValidationError(null);
      setLabelValidationError(null);
      setSchemeValidationError(null);
      setSubmissionAlertMessage(null);
      setDuplicateMatchedAccount(null);
      setIsUnauthorizedPromptVisible(false);
    }
  }, [isOpen]);

  const submitRegistrationAction = useAsyncAction(async (payload: RegisterSmartAccountPayload) => {
    try {
      const createdAccount = await resolvedClient.registerSmartAccount(payload);
      onRegistered(createdAccount);
      return createdAccount;
    } catch (caughtError) {
      const normalizedError = normalizeApiError(caughtError);

      if (normalizedError.status === 401 || normalizedError.code === "UNAUTHORIZED") {
        setIsUnauthorizedPromptVisible(true);
        setSubmissionAlertMessage(
          "Operator authentication is required. Enter a valid Bearer token, then click Register Smart Account again to retry.",
        );
        onUnauthorized();
        return undefined;
      }

      if (normalizedError.status === 409 || normalizedError.code === "CONFLICT") {
        const matchedAccount =
          existingAccounts.find(
            (existingAccount) => existingAccount.contractId === payload.contractId,
          ) ?? null;
        setDuplicateMatchedAccount(matchedAccount);
        setSubmissionAlertMessage("This contract is already registered on the active network.");
        return undefined;
      }

      if (isUnknownWasmSchemeError(caughtError)) {
        setIsSchemeOverrideRequired(true);
        setSubmissionAlertMessage(
          "This contract's WASM hash is not in KNOWN_AUTH_DIGEST_SCHEMES. Select an authDigestSchemeOverride below and resubmit.",
        );
        return undefined;
      }

      setSubmissionAlertMessage(
        caughtError instanceof ApiClientError ? caughtError.message : normalizedError.userMessage,
      );
      return undefined;
    }
  });

  function validateFormInputs(): RegisterSmartAccountPayload | null {
    const normalizedContractId = contractIdInput.trim();
    const normalizedLabel = labelInput.trim();
    let hasValidationError = false;

    if (!isValidContractId(normalizedContractId)) {
      setContractIdValidationError(
        "Contract ID must be a 56-character Stellar address starting with C (uppercase A-Z, 2-7).",
      );
      hasValidationError = true;
    } else {
      setContractIdValidationError(null);
    }

    if (normalizedLabel.length === 0 || normalizedLabel.length > MAX_ACCOUNT_LABEL_LENGTH) {
      setLabelValidationError(
        `Label must be between 1 and ${MAX_ACCOUNT_LABEL_LENGTH} characters.`,
      );
      hasValidationError = true;
    } else {
      setLabelValidationError(null);
    }

    if (isSchemeOverrideRequired && selectedDigestSchemeOverride === "") {
      setSchemeValidationError("Select an auth digest scheme to continue registration.");
      hasValidationError = true;
    } else {
      setSchemeValidationError(null);
    }

    if (hasValidationError) {
      return null;
    }

    const payload: RegisterSmartAccountPayload = {
      contractId: normalizedContractId,
      label: normalizedLabel,
    };

    const trimmedCustomPassphrase = customNetworkPassphraseInput.trim();
    if (isPassphraseOverrideEnabled && trimmedCustomPassphrase.length > 0) {
      payload.networkPassphrase = trimmedCustomPassphrase;
    }

    if (selectedDigestSchemeOverride !== "") {
      payload.authDigestSchemeOverride = selectedDigestSchemeOverride;
    }

    return payload;
  }

  function handleFormSubmit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setSubmissionAlertMessage(null);
    setDuplicateMatchedAccount(null);
    setIsUnauthorizedPromptVisible(false);

    const validatedPayload = validateFormInputs();
    if (!validatedPayload) {
      return;
    }

    void submitRegistrationAction.execute(validatedPayload);
  }

  const contractIdDescribedBy = contractIdValidationError
    ? `${contractIdHintId} ${contractIdErrorId}`
    : contractIdHintId;

  const labelDescribedBy = labelValidationError ? `${labelHintId} ${labelErrorId}` : labelHintId;

  return (
    <SlideOverDrawer
      isOpen={isOpen}
      title="Register Smart Account"
      onClose={onClose}
      preventClose={submitRegistrationAction.isPending}
    >
      <style>{REGISTER_DRAWER_STYLES}</style>

      <form className="register-drawer-form" onSubmit={handleFormSubmit} noValidate>
        {submissionAlertMessage !== null && (
          <div className="banner banner--danger register-drawer-alert" role="alert">
            <div className="register-drawer-alert-content">
              <span>{submissionAlertMessage}</span>
              {duplicateMatchedAccount !== null && (
                <Link
                  to={`/accounts/${duplicateMatchedAccount.id}`}
                  className="register-drawer-duplicate-link"
                  onClick={onClose}
                >
                  Inspect existing account: {duplicateMatchedAccount.label}
                </Link>
              )}
              {isUnauthorizedPromptVisible && (
                <span className="text-meta">
                  Your contract ID and label remain preserved so you can resubmit immediately.
                </span>
              )}
            </div>
          </div>
        )}

        <div className="field">
          <label htmlFor={contractIdInputId} className="field-label">
            SmartAccount Contract ID
          </label>
          <input
            id={contractIdInputId}
            type="text"
            className="input input--mono"
            value={contractIdInput}
            onChange={(changeEvent) => {
              setContractIdInput(changeEvent.target.value);
              if (contractIdValidationError) {
                setContractIdValidationError(null);
              }
            }}
            placeholder="CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
            aria-describedby={contractIdDescribedBy}
            aria-invalid={contractIdValidationError !== null}
            disabled={submitRegistrationAction.isPending}
          />
          <p id={contractIdHintId} className="text-meta register-drawer-hint">
            Pattern: 56-character Soroban contract Strkey starting with C (A-Z, 2-7).
          </p>
          {contractIdValidationError !== null && (
            <p id={contractIdErrorId} className="field-error" role="alert">
              {contractIdValidationError}
            </p>
          )}
        </div>

        <div className="field">
          <label htmlFor={labelInputId} className="field-label">
            Account Label
          </label>
          <input
            id={labelInputId}
            type="text"
            className="input"
            value={labelInput}
            maxLength={MAX_ACCOUNT_LABEL_LENGTH}
            onChange={(changeEvent) => {
              setLabelInput(changeEvent.target.value);
              if (labelValidationError) {
                setLabelValidationError(null);
              }
            }}
            placeholder="Treasury Operations Multisig"
            aria-describedby={labelDescribedBy}
            aria-invalid={labelValidationError !== null}
            disabled={submitRegistrationAction.isPending}
          />
          <p id={labelHintId} className="text-meta register-drawer-hint">
            Descriptive operator label (1 to {MAX_ACCOUNT_LABEL_LENGTH} characters).
          </p>
          {labelValidationError !== null && (
            <p id={labelErrorId} className="field-error" role="alert">
              {labelValidationError}
            </p>
          )}
        </div>

        <div className="register-drawer-network-box">
          <div className="register-drawer-network-header">
            <span className="field-label">Active Network Passphrase</span>
            <span className="status-badge status-badge--muted">Server Config</span>
          </div>
          <code className="text-mono-code register-drawer-passphrase">
            {serverNetworkPassphrase}
          </code>

          <label className="register-drawer-checkbox-label">
            <input
              type="checkbox"
              checked={isPassphraseOverrideEnabled}
              onChange={(changeEvent) => {
                setIsPassphraseOverrideEnabled(changeEvent.target.checked);
              }}
              disabled={submitRegistrationAction.isPending}
            />
            <span className="text-meta">Supply explicit network passphrase (advanced)</span>
          </label>

          {isPassphraseOverrideEnabled && (
            <div className="field">
              <label htmlFor={customPassphraseInputId} className="field-label">
                Explicit Network Passphrase
              </label>
              <input
                id={customPassphraseInputId}
                type="text"
                className="input input--mono"
                value={customNetworkPassphraseInput}
                onChange={(changeEvent) => {
                  setCustomNetworkPassphraseInput(changeEvent.target.value);
                }}
                placeholder={serverNetworkPassphrase}
                disabled={submitRegistrationAction.isPending}
              />
            </div>
          )}
        </div>

        {isSchemeOverrideRequired && (
          <fieldset
            className="register-drawer-scheme-fieldset"
            aria-labelledby={schemeOverrideLegendId}
          >
            <legend id={schemeOverrideLegendId} className="field-label">
              Auth Digest Scheme Override (Required for Unknown WASM)
            </legend>
            <p className="text-meta register-drawer-hint">
              Select the authorization digest scheme implemented by this SmartAccount contract:
            </p>

            <label className="register-drawer-radio-option">
              <input
                type="radio"
                name="authDigestSchemeOverride"
                value="preimage-v1"
                checked={selectedDigestSchemeOverride === "preimage-v1"}
                onChange={() => {
                  setSelectedDigestSchemeOverride("preimage-v1");
                  setSchemeValidationError(null);
                }}
                disabled={submitRegistrationAction.isPending}
              />
              <span>
                <strong className="text-mono-code">preimage-v1</strong>
                <span className="text-meta register-drawer-radio-desc">
                  Standard Soroban auth preimage XDR hash (recommended for modern builds)
                </span>
              </span>
            </label>

            <label className="register-drawer-radio-option">
              <input
                type="radio"
                name="authDigestSchemeOverride"
                value="legacy-concat"
                checked={selectedDigestSchemeOverride === "legacy-concat"}
                onChange={() => {
                  setSelectedDigestSchemeOverride("legacy-concat");
                  setSchemeValidationError(null);
                }}
                disabled={submitRegistrationAction.isPending}
              />
              <span>
                <strong className="text-mono-code">legacy-concat</strong>
                <span className="text-meta register-drawer-radio-desc">
                  Legacy concatenated digest layout for older SmartAccount contracts
                </span>
              </span>
            </label>

            {schemeValidationError !== null && (
              <p className="field-error" role="alert">
                {schemeValidationError}
              </p>
            )}
          </fieldset>
        )}

        <div className="register-drawer-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={submitRegistrationAction.isPending}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitRegistrationAction.isPending || isNodeDegraded}
            title={
              isNodeDegraded
                ? "Registration is disabled while coordinator or Stellar RPC is unavailable."
                : undefined
            }
          >
            {submitRegistrationAction.isPending && (
              <span className="btn-spinner" aria-hidden="true" />
            )}
            <span>
              {submitRegistrationAction.isPending ? "Registering..." : "Register Smart Account"}
            </span>
          </button>
        </div>
      </form>
    </SlideOverDrawer>
  );
}

const REGISTER_DRAWER_STYLES = `
.register-drawer-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.register-drawer-alert-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.register-drawer-duplicate-link {
  color: inherit;
  font-weight: 600;
  text-decoration: underline;
}

.register-drawer-hint {
  margin: 0;
}

.register-drawer-network-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  background-color: var(--bg-canvas);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.register-drawer-network-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.register-drawer-passphrase {
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.register-drawer-checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  cursor: pointer;
}

.register-drawer-scheme-fieldset {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  border: 2px solid var(--status-warn-fg);
  border-radius: var(--radius-card);
  background-color: var(--status-warn-bg);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.register-drawer-radio-option {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-2);
  border-radius: var(--radius-control);
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  cursor: pointer;
}

.register-drawer-radio-desc {
  display: block;
}

.register-drawer-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-3);
  padding-top: var(--space-2);
  border-top: 1px solid var(--border-default);
}
`;
