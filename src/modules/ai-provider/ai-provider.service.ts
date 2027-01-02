import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { SecretBox } from '../../common/utils/crypto.util';
import {
  type AiProvider,
  type AssessmentConfig,
  DEFAULT_AI_MODELS,
  type SecurityConfig,
} from '../../config/configuration';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import type { AiProviderSettingsViewDto, AiProvidersDto } from './ai-provider.responses';
import { AiBusyError } from './ai-caller';
import { AiConnection, AiRefusedError } from './ai-connection';
import type { AiProviderSettingsDto } from './ai-provider.dto';
import {
  AI_CHOICES,
  AI_LABELS,
  type AiChoice,
  type AiSettings,
  DEFAULT_AZURE_API_VERSION,
  modelOf,
} from './ai-provider.types';
import { azureOrigin } from './azure-endpoint';

const COLUMN = {
  google: 'google',
  anthropic: 'anthropic',
  openai: 'openai',
  'azure-openai': 'azureOpenai',
} as const satisfies Record<AiChoice, string>;

/** One provider's setup as it is sealed. Empty strings mean "not given". */
interface SavedSetup {
  /** Empty when the key set in the environment for the same provider is used. */
  api_key: string;
  model: string;
  fallback_model: string;
  endpoint: string;
  deployment: string;
  api_version: string;
}

type Row = Prisma.AiProviderSettingGetPayload<object>;

/** A saved choice that cannot be used: its key is gone, or cannot be opened. */
export class AiSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiSettingsError';
  }
}

/**
 * Which AI provider is in force: the super admin's saved choice, or the environment settings
 * when nothing is saved. Read from the database each time it is needed, never kept, so a change
 * made through the API reaches the worker's next job without a restart.
 */
@Injectable()
export class AiProviderService extends PrismaRepository {
  private readonly box: SecretBox;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly connection: AiConnection,
    private readonly config: ConfigService,
  ) {
    super(txHost);
    const security = config.getOrThrow<SecurityConfig>('security');
    this.box = new SecretBox(security.encryptionKey, security.previousEncryptionKeys);
  }

  // ── For the services that call a provider ──────────────────────────────────

  /** The provider to call now, with its key. */
  async current(): Promise<AiSettings> {
    return this.inForce(await this.row());
  }

  /** The provider in force by name, and whether it has a key. For the System page. */
  async summary(): Promise<{ provider: string; configured: boolean }> {
    const row = await this.row();
    try {
      const ai = this.inForce(row);
      return { provider: ai.provider, configured: ai.provider === 'fake' || ai.apiKey.length > 0 };
    } catch (err) {
      if (err instanceof AiSettingsError && row) {
        return { provider: row.provider, configured: false };
      }
      throw err;
    }
  }

  // ── For the super admin's settings ─────────────────────────────────────────

  /** What is in force and what is saved for each provider. Keys are never returned. */
  async settings(): Promise<AiProviderSettingsViewDto> {
    const row = await this.row();
    const { environment } = this;
    const states = Object.fromEntries(
      AI_CHOICES.map((name) => {
        const saved = this.tryOpen(row, name);
        return [
          name,
          {
            label: AI_LABELS[name],
            configured: saved !== null,
            // Where the key would come from if this provider were used as it stands.
            key: saved?.api_key ? 'saved' : this.environmentKey(name, saved) ? 'environment' : null,
            model: saved?.model ?? '',
            default_model: DEFAULT_AI_MODELS[name],
            fallback_model: saved?.fallback_model ?? '',
            ...(name === 'azure-openai' && {
              endpoint: saved?.endpoint ?? '',
              deployment: saved?.deployment ?? '',
              api_version: saved?.api_version ?? '',
              default_api_version: DEFAULT_AZURE_API_VERSION,
            }),
          },
        ];
      }),
    );
    let problem: string | null = null;
    let active = environment;
    try {
      active = this.inForce(row);
    } catch (err) {
      if (!(err instanceof AiSettingsError)) throw err;
      problem = err.message;
    }
    return {
      /** Which settings apply now. */
      source: row ? ('saved' as const) : ('environment' as const),
      provider: (row?.provider as AiProvider | undefined) ?? environment.provider,
      model: problem ? '' : modelOf(active),
      fallback_model: problem ? '' : active.fallbackModel,
      /** Why the saved choice cannot be used, when it cannot. */
      problem,
      providers: states as unknown as AiProvidersDto,
      /** What applies when nothing is saved. Names only. */
      environment: {
        provider: environment.provider,
        label: AI_LABELS[environment.provider],
        model: modelOf(environment),
        fallback_model: environment.fallbackModel,
        configured: environment.provider === 'fake' || environment.apiKey.length > 0,
      },
      updated_at: row?.updatedAt.toISOString() ?? null,
    };
  }

  /**
   * Chooses a provider and saves its setup, after checking it. A key or model the provider
   * refuses is not saved. A provider that is too busy to say is: `verified` is then false.
   */
  async save(dto: AiProviderSettingsDto, user: AuthenticatedUser) {
    const row = await this.row();
    const setup = this.setupFrom(dto, this.tryOpen(row, dto.provider));
    const ai = this.toSettings(dto.provider, setup);
    if (!ai.apiKey) {
      throw DomainError.validation(
        'api_key',
        dto.provider === 'azure-openai' && !dto.api_key
          ? 'Enter the API key for this Azure OpenAI endpoint.'
          : `Enter the ${AI_LABELS[dto.provider]} API key.`,
      );
    }
    const verified = await this.verify(ai);

    const data = {
      provider: dto.provider,
      [COLUMN[dto.provider]]: this.box.seal(JSON.stringify(setup)),
      updatedById: user.id,
      updatedAt: this.clock.now(),
    };
    await this.db.aiProviderSetting.upsert({
      where: { id: 1 },
      create: { id: 1, ...data },
      update: data,
    });
    return { ...(await this.settings()), verified };
  }

  /** Forgets the saved choice and every saved key: the environment settings apply again. */
  async clear() {
    await this.db.aiProviderSetting.deleteMany();
    return this.settings();
  }

  /** Checks the provider in force still accepts its key and model. */
  async test() {
    let ai: AiSettings;
    try {
      ai = await this.current();
    } catch (err) {
      if (err instanceof AiSettingsError) {
        throw DomainError.unprocessable(ErrorCode.SERVICE_UNAVAILABLE, err.message);
      }
      throw err;
    }
    if (!(await this.verify(ai))) {
      throw DomainError.unprocessable(
        ErrorCode.SERVICE_UNAVAILABLE,
        `${AI_LABELS[ai.provider]} is busy or could not be reached. Try again in a few minutes.`,
      );
    }
    return { provider: ai.provider, model: modelOf(ai), ok: true };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private get environment(): AiSettings {
    return this.config.getOrThrow<AssessmentConfig>('assessment').ai;
  }

  private row(): Promise<Row | null> {
    return this.db.aiProviderSetting.findUnique({ where: { id: 1 } });
  }

  private tryOpen(row: Row | null, name: AiChoice): SavedSetup | null {
    const sealed = row?.[COLUMN[name]];
    if (!sealed) return null;
    try {
      return JSON.parse(this.box.open(sealed)) as SavedSetup;
    } catch {
      // Sealed with an encryption key this service no longer has.
      return null;
    }
  }

  private inForce(row: Row | null): AiSettings {
    if (!row) return this.environment;
    const name = AI_CHOICES.find((choice) => choice === row.provider);
    const saved = name ? this.tryOpen(row, name) : null;
    if (!name || !saved) {
      throw new AiSettingsError(
        'The saved AI provider settings could not be read. The super admin needs to enter them again in Settings.',
      );
    }
    const ai = this.toSettings(name, saved);
    if (!ai.apiKey) {
      throw new AiSettingsError(
        `There is no API key for ${AI_LABELS[name]}. The super admin needs to enter one in Settings.`,
      );
    }
    return ai;
  }

  private toSettings(provider: AiChoice, saved: SavedSetup): AiSettings {
    return {
      provider,
      apiKey: saved.api_key || this.environmentKey(provider, saved),
      model: saved.model || DEFAULT_AI_MODELS[provider],
      fallbackModel: saved.fallback_model,
      azure: {
        endpoint: saved.endpoint,
        deployment: saved.deployment,
        apiVersion: saved.api_version || DEFAULT_AZURE_API_VERSION,
      },
    };
  }

  /**
   * The environment's key, when it is for this provider. An Azure key is only ever sent to the
   * endpoint it was set with, so typing another endpoint cannot be used to collect it.
   */
  private environmentKey(provider: AiChoice, saved: SavedSetup | null): string {
    const { environment } = this;
    if (environment.provider !== provider) return '';
    if (provider === 'azure-openai' && saved) {
      const own = azureOrigin(environment.azure.endpoint);
      if (!own || own !== saved.endpoint) return '';
    }
    return environment.apiKey;
  }

  private setupFrom(dto: AiProviderSettingsDto, saved: SavedSetup | null): SavedSetup {
    const azure = dto.provider === 'azure-openai';
    let endpoint = '';
    if (azure) {
      const origin = dto.endpoint ? azureOrigin(dto.endpoint) : null;
      if (!origin) {
        throw DomainError.validation(
          'endpoint',
          'Enter the address of your Azure OpenAI resource, such as https://my-resource.openai.azure.com.',
        );
      }
      if (!dto.deployment) {
        throw DomainError.validation('deployment', 'Enter the name of the deployment to use.');
      }
      endpoint = origin;
    }
    const model = azure ? dto.deployment : (dto.model ?? DEFAULT_AI_MODELS[dto.provider]);
    if (dto.fallback_model && dto.fallback_model === model) {
      throw DomainError.validation(
        'fallback_model',
        `Choose a different ${azure ? 'deployment' : 'model'} from the main one, or leave this empty.`,
      );
    }
    // Same rule as for the environment's key: a saved Azure key stays with its endpoint.
    const kept = azure && saved?.endpoint !== endpoint ? '' : (saved?.api_key ?? '');
    return {
      api_key: dto.api_key ?? kept,
      model: azure ? '' : (dto.model ?? ''),
      fallback_model: dto.fallback_model ?? '',
      endpoint,
      deployment: azure ? (dto.deployment ?? '') : '',
      api_version: azure ? (dto.api_version ?? '') : '',
    };
  }

  /** False when the provider is too busy to say. Throws, naming the field, when it refuses. */
  private async verify(ai: AiSettings): Promise<boolean> {
    try {
      await this.connection.check(ai);
      return true;
    } catch (err) {
      if (err instanceof AiBusyError) return false;
      if (!(err instanceof AiRefusedError)) throw err;
      const azure = ai.provider === 'azure-openai';
      const field = {
        key: 'api_key',
        model: azure ? 'deployment' : 'model',
        fallback: 'fallback_model',
        setup: azure ? 'endpoint' : 'model',
      }[err.about];
      throw DomainError.validation(field, err.message);
    }
  }
}
