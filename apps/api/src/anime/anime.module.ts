import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import {
  ANIME_SOURCE_ADAPTERS,
  AnimeImportService,
} from './anime-import.service';
import { AnimeListService } from './anime-list.service';
import { AnimeSlugClaimService } from './anime-slug-claim.service';
import { AnimeSearchService } from './anime-search.service';
import { AnimeController } from './anime.controller';
import { AnimeService } from './anime.service';
import { FranchiseWalker } from './franchise-walker.service';
import { AnimeFranchiseService } from './franchise.service';
import { ImportLimits } from './import-limits';
import { ListFetchLimits } from './list-fetch-limits';
import { SearchInFlight } from './search-in-flight';
import { SearchLimits } from './search-limits';
import { SourceBackoff } from './source-backoff';
import { AniListAdapter } from './sources/anilist.adapter';
import { JikanAdapter } from './sources/jikan.adapter';
import {
  AnimeSourceSettings,
  EnvironmentAnimeSourceSettings,
} from './sources/source-settings';
import { VisitorSweepScheduler } from './visitor-sweep.scheduler';

@Module({
  imports: [PrismaModule],
  controllers: [AnimeController],
  providers: [
    { provide: AnimeSourceSettings, useClass: EnvironmentAnimeSourceSettings },
    AniListAdapter,
    JikanAdapter,
    {
      provide: ANIME_SOURCE_ADAPTERS,
      useFactory: (anilist: AniListAdapter, jikan: JikanAdapter) => [
        anilist,
        jikan,
      ],
      inject: [AniListAdapter, JikanAdapter],
    },
    AnimeImportService,
    AnimeService,
    AnimeListService,
    AnimeSlugClaimService,
    AnimeSearchService,
    SearchInFlight,
    FranchiseWalker,
    SourceBackoff,
    ImportLimits,
    ListFetchLimits,
    SearchLimits,
    AnimeFranchiseService,
    VisitorSweepScheduler,
  ],
})
export class AnimeModule {}
