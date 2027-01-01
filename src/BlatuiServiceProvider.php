<?php

namespace BlatUI;

use BlatUI\Console\Commands\AddCommand;
use BlatUI\Console\Commands\DoctorCommand;
use BlatUI\Console\Commands\InitCommand;
use BlatUI\Console\Commands\ListCommand;
use BlatUI\Console\Commands\McpCommand;
use BlatUI\Console\Commands\UpdateCommand;
use Illuminate\Cache\CacheManager;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\ServiceProvider;
use TailwindMerge\Contracts\TailwindMergeContract;
use TailwindMerge\TailwindMerge;

class BlatuiServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(dirname(__DIR__).'/config/blatui.php', 'blatui');

        $this->app->singleton(Registry::class, fn () => new Registry);
    }

    public function boot(): void
    {
        $this->memoizeTailwindMerge();

        if ($this->app->runningInConsole()) {
            $this->commands([
                InitCommand::class,
                ListCommand::class,
                AddCommand::class,
                UpdateCommand::class,
                DoctorCommand::class,
                McpCommand::class,
            ]);

            // Foundations: theme tokens (CSS) + the Alpine/calendar engine (JS).
            // blatui.js is the greenfield bootstrap; blatui-core.js is the engine
            // (exports registerBlatUI) for apps that already run their own Alpine.
            // Components only — charts are NOT included here.
            // php artisan vendor:publish --tag=blatui-foundations
            $this->publishes([
                dirname(__DIR__).'/stubs/foundations/app.css' => resource_path('css/blatui.css'),
                dirname(__DIR__).'/stubs/foundations/app.js' => resource_path('js/blatui.js'),
                dirname(__DIR__).'/stubs/foundations/blatui-core.js' => resource_path('js/blatui-core.js'),
            ], 'blatui-foundations');

            // Opt-in chart engine (exports registerCharts). Only needed by apps
            // that use <x-ui.chart>; pulls in ApexCharts (~140kb, lazy-loaded).
            // php artisan vendor:publish --tag=blatui-charts
            $this->publishes([
                dirname(__DIR__).'/stubs/foundations/blatui-charts.js' => resource_path('js/blatui-charts.js'),
            ], 'blatui-charts');
        }
    }

    /**
     * Wrap TailwindMerge's cache store with Laravel's per-request memoized
     * driver (Laravel 12+) so repeated twMerge() calls across BlatUI
     * components avoid redundant remote cache round-trips (has + get per call).
     */
    protected function memoizeTailwindMerge(): void
    {
        if (
            ! interface_exists(TailwindMergeContract::class)
            || ! class_exists(TailwindMerge::class)
            || ! method_exists(CacheManager::class, 'memo')
        ) {
            return;
        }

        $this->app->singleton(
            TailwindMergeContract::class,
            static fn (): TailwindMerge => TailwindMerge::factory()
                ->withConfiguration(config('tailwind-merge', []))
                ->withCache(Cache::memo())
                ->make(),
        );
    }
}
