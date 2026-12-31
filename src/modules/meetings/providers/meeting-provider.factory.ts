import { Injectable } from '@nestjs/common';
import { GoogleMeetProvider } from './google-meet.provider';
import { MeetingProvider, MeetingProviderName, ProviderCredentials } from './meeting-provider';
import { TeamsProvider } from './teams.provider';
import { ZoomProvider } from './zoom.provider';

/** Builds the client for a provider from its saved credentials. Replaced in tests. */
@Injectable()
export class MeetingProviderFactory {
  build<N extends MeetingProviderName>(
    name: N,
    credentials: ProviderCredentials[N],
  ): MeetingProvider;
  build(name: MeetingProviderName, credentials: ProviderCredentials[MeetingProviderName]) {
    switch (name) {
      case 'zoom':
        return new ZoomProvider(credentials as ProviderCredentials['zoom']);
      case 'google_meet':
        return new GoogleMeetProvider(credentials as ProviderCredentials['google_meet']);
      case 'teams':
        return new TeamsProvider(credentials as ProviderCredentials['teams']);
    }
  }
}
