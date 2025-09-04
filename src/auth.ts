import { Stagehand } from '@browserbasehq/stagehand';
import { config } from './config.js';
import logger from './logger.js';
import { RetryUtils } from './utils.js';
import { ContextManager } from './context-manager.js';
import type { 
  Config, 
  StagehandConfig, 
  ActConfig, 
  ObserveConfig, 
  AuthResult
} from './types.js';
import { AuthenticationError } from './types.js';

/**
 * Authentication handler for Plain.app
 */
export class PlainAuthenticator {
  private config: Config;
  private stagehand: Stagehand | null = null;
  private page: any | null = null;
  private isAuthenticated: boolean = false;
  private sessionId: string | null = null;
  private contextManager: ContextManager;
  private contextId: string = '';

  constructor(options: Partial<Config> = {}) {
    this.config = { ...config, ...options };
    this.contextManager = new ContextManager(this.config);
  }

  /**
   * Get model configuration for page methods
   */
  private getModelConfig(): Partial<ActConfig> {
    if (this.config.ai?.anthropicApiKey) {
      return {
        modelName: 'claude-3-5-sonnet-latest',
        modelClientOptions: {
          apiKey: this.config.ai.anthropicApiKey,
        },
      };
    } else if (this.config.ai?.openaiApiKey) {
      return {
        modelName: 'gpt-4o',
        modelClientOptions: {
          apiKey: this.config.ai.openaiApiKey,
        },
      };
    }
    return {};
  }

  /**
   * Initialize Stagehand with Browserbase
   */
  async initialize(): Promise<string> {
    try {
      logger.logStep('Initializing Stagehand with Browserbase and persistent context');
      
      // Get or create persistent context
      this.contextId = await this.contextManager.getOrCreateContext();
      
      const stagehandConfig: any = {
        env: 'BROWSERBASE',
        apiKey: this.config.browserbase.apiKey,
        projectId: this.config.browserbase.projectId,
        headless: this.config.browser.headless,
        // Add context configuration for persistence
        browserbaseSessionCreateParams: {
          browserSettings: {
            context: {
              id: this.contextId,
              persist: true
            }
          }
        }
      };

      // Add LLM configuration if available
      if (this.config.ai?.anthropicApiKey) {
        stagehandConfig.modelName = 'claude-3-5-sonnet-latest';
        stagehandConfig.modelClientOptions = {
          apiKey: this.config.ai.anthropicApiKey,
        };
        logger.info('Using Anthropic Claude for Stagehand');
      } else if (this.config.ai?.openaiApiKey) {
        stagehandConfig.modelName = 'gpt-4o';
        stagehandConfig.modelClientOptions = {
          apiKey: this.config.ai.openaiApiKey,
        };
        logger.info('Using OpenAI GPT-4o for Stagehand');
      } else {
        logger.warn('No LLM API key configured. Stagehand may not work properly.');
      }

      logger.debug('Final Stagehand config with context', { 
        env: stagehandConfig.env,
        hasApiKey: !!stagehandConfig.apiKey,
        hasProjectId: !!stagehandConfig.projectId,
        contextId: this.contextId,
        modelName: stagehandConfig.modelName,
        hasModelClientOptions: !!stagehandConfig.modelClientOptions,
        modelClientOptionsKeys: stagehandConfig.modelClientOptions ? Object.keys(stagehandConfig.modelClientOptions) : []
      });

      this.stagehand = new Stagehand(stagehandConfig);

      await this.stagehand.init();
      this.page = this.stagehand.page;
      this.sessionId = this.stagehand.browserbaseSessionID || null;

      // Configure viewport
      await this.page.setViewportSize({
        width: this.config.browser.viewport.width,
        height: this.config.browser.viewport.height,
      });

      logger.logSuccess('Stagehand initialized with persistent context', { 
        sessionId: this.sessionId,
        contextId: this.contextId,
        viewport: this.config.browser.viewport,
      });

      return this.sessionId!;
    } catch (error) {
      logger.logError('Failed to initialize Stagehand', error as Error);
      throw error;
    }
  }

  /**
   * Check if we're already authenticated using the persistent context
   */
  async checkExistingAuthentication(): Promise<boolean> {
    try {
      if (!this.page) {
        throw new AuthenticationError('Page not initialized');
      }

      logger.logStep('Checking for existing authentication in context');
      
      // Navigate directly to the analytics page to test authentication
      const analyticsUrl = `https://app.plain.com/workspace/${this.config.plain.workspaceId}/insights/reporting/`;
      
      await this.page.goto(analyticsUrl, { 
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      // Wait a moment for potential redirects
      await this.page.waitForTimeout(3000);
      
      const currentUrl = this.page.url();
      logger.debug('Current URL after navigation', { url: currentUrl });

      // Check if we're on the analytics page (authenticated) or redirected to login
      if (currentUrl.includes('/insights/reporting/') && currentUrl.includes(this.config.plain.workspaceId)) {
        logger.logSuccess('✅ Already authenticated via persistent context!');
        this.isAuthenticated = true;
        return true;
      } else if (currentUrl.includes('/login') || currentUrl.includes('/auth')) {
        logger.info('🔐 Authentication required - context has no saved session');
        return false;
      } else {
        logger.debug('Unknown authentication state', { currentUrl });
        return false;
      }
    } catch (error) {
      logger.debug('Authentication check failed', { error: (error as Error).message });
      return false;
    }
  }

  /**
   * Navigate directly to analytics page (triggers authentication if needed)
   */
  async navigateToLogin(): Promise<boolean> {
    try {
      if (!this.page) {
        throw new AuthenticationError('Page not initialized');
      }

      // Try navigating directly to the analytics page instead of generic login
      const analyticsUrl = `${this.config.plain.baseUrl}/workspace/${this.config.plain.workspaceId}/insights/reporting/`;
      logger.logStep('Navigating directly to Plain.app analytics (will trigger auth)', { url: analyticsUrl });

      await this.page.goto(analyticsUrl, { 
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      // Wait for the page to be fully loaded or potential redirect
      await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      
      const currentUrl = this.page.url();
      logger.debug('URL after navigation', { url: currentUrl });

      // Check if we were automatically redirected to Google OAuth
      if (currentUrl.includes('accounts.google.com')) {
        logger.logSuccess('Automatically redirected to Google OAuth from analytics page');
        return true;
      }

      // Check if we're on a Plain.app login/auth page
      if (currentUrl.includes('plain.com') && (currentUrl.includes('login') || currentUrl.includes('auth'))) {
        logger.logSuccess('Navigated to Plain.app authentication page');
        return true;
      }

      // Check if we're already authenticated and on the analytics page
      if (currentUrl.includes('/insights/reporting/')) {
        logger.logSuccess('Already authenticated - on analytics page');
        this.isAuthenticated = true;
        return true;
      }

      // Any other Plain.com page that might need authentication
      if (currentUrl.includes('plain.com')) {
        logger.logSuccess('On Plain.app page, proceeding with authentication');
        return true;
      }

      // Unexpected redirect
      logger.warn('Unexpected redirect after analytics navigation', { url: currentUrl });
      return true;
      
    } catch (error) {
      logger.logError('Failed to navigate to analytics page', error as Error);
      throw error;
    }
  }

  /**
   * Perform Google OAuth login for Plain.app
   */
  async performLogin(): Promise<boolean> {
    try {
      if (!this.page) {
        throw new AuthenticationError('Page not initialized');
      }

      logger.logStep('Starting Google OAuth login process');

      // Take a screenshot for debugging
      await this.page.screenshot({ path: 'debug-login-page.png' });
      logger.debug('Login page screenshot saved');

      // Check if we're already on Google OAuth page or need to click sign in
      const currentUrl = this.page.url();
      logger.debug('Current URL at login start', { url: currentUrl });

      // If we're already on Google OAuth page (auto-redirected), skip to OAuth flow
      if (currentUrl.includes('accounts.google.com')) {
        logger.logStep('Already on Google OAuth page, proceeding directly to authentication');
      }
      // If we're already authenticated and on analytics page, we're done
      else if (currentUrl.includes('/insights/reporting/')) {
        logger.logSuccess('Already authenticated and on analytics page');
        this.isAuthenticated = true;
        return true;
      }
      // If we're on Plain login/auth page, look for Google sign-in button
      else if (currentUrl.includes('plain.com')) {
        logger.logStep('Looking for Google sign-in button on Plain.app');
        
        // Look for various Google sign-in button variations
        const googleSignInActions = [
          'Click the "Sign in with Google" button',
          'Click the Google sign-in button',
          'Click "Continue with Google"',
          'Click the button with Google logo',
          'Click "Sign in with Google"',
          'Click the OAuth button',
        ];

        let googleButtonFound = false;
        for (const action of googleSignInActions) {
          try {
            const actConfig: ActConfig = { action, ...this.getModelConfig() };
            await this.page.act(actConfig);
            logger.logSuccess(`Google sign-in button clicked: ${action}`);
            googleButtonFound = true;
            break;
          } catch (actionError) {
            logger.debug(`Google sign-in action failed: ${action}`, actionError);
            continue;
          }
        }

        if (!googleButtonFound) {
          // Try to observe what's on the page
          const observeConfig: ObserveConfig = {
            instruction: 'Look for any sign-in buttons, login options, or authentication elements',
            ...this.getModelConfig()
          };
          
          const pageElements = await this.page.observe(observeConfig);
          logger.debug('Available page elements', { elements: pageElements });
          throw new AuthenticationError('Could not find Google sign-in button on Plain.app login page');
        }

        // Wait for redirect to Google OAuth
        await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      }

      // Now we should be on Google OAuth page
      const googleUrl = this.page.url();
      logger.debug('URL after Google sign-in click', { url: googleUrl });

      if (googleUrl.includes('accounts.google.com')) {
        logger.logStep('Now on Google OAuth page, proceeding with Google authentication');
        
        // Fill Google email
        logger.logStep('Filling Google email field');
        await this.page.act({
          action: `Type "${this.config.plain.email}" in the email input field`,
          ...this.getModelConfig()
        });

        await RetryUtils.sleep(1000);

        // Click Next or Continue
        logger.logStep('Clicking Next/Continue after email');
        const nextActions = [
          'Click the "Next" button',
          'Click "Continue"',
          'Click the next button',
          'Press Enter to continue',
        ];

        for (const action of nextActions) {
          try {
            await this.page.act({ action, ...this.getModelConfig() });
            logger.logSuccess(`Next action completed: ${action}`);
            break;
          } catch (actionError) {
            logger.debug(`Next action failed: ${action}`, actionError);
            continue;
          }
        }

        // Wait for password page
        await this.page.waitForLoadState('networkidle', { timeout: 10000 });
        await RetryUtils.sleep(2000);

        // Fill Google password
        logger.logStep('Filling Google password field');
        await this.page.act({
          action: `Type "${this.config.plain.password}" in the password input field`,
          ...this.getModelConfig()
        });

        await RetryUtils.sleep(1000);

        // Click Sign In
        logger.logStep('Clicking Google Sign In button');
        const signInActions = [
          'Click the "Sign in" button',
          'Click "Next"',
          'Click the sign in button',
          'Press Enter to sign in',
        ];

        for (const action of signInActions) {
          try {
            await this.page.act({ action, ...this.getModelConfig() });
            logger.logSuccess(`Sign in action completed: ${action}`);
            break;
          } catch (actionError) {
            logger.debug(`Sign in action failed: ${action}`, actionError);
            continue;
          }
        }

        // Wait for OAuth completion and redirect back to Plain
        logger.logStep('Waiting for OAuth completion and redirect to Plain.app');
        await this.page.waitForLoadState('networkidle', { timeout: 30000 });

        // Check for 2FA challenges
        await this.handle2FA();

        // Give extra time for the OAuth flow to complete
        await RetryUtils.sleep(3000);

      } else {
        logger.logStep('Not redirected to Google OAuth, checking current state');
      }

      // Verify login success by checking final URL
      const finalUrl = this.page.url();
      logger.debug('Final URL after OAuth flow', { url: finalUrl });

      // Check if we're successfully logged into Plain.app
      if (finalUrl.includes('/workspace/') || finalUrl.includes('/dashboard') || 
          finalUrl.includes('/insights/reporting/') ||
          (finalUrl.includes('plain.com') && !finalUrl.includes('/login') && !finalUrl.includes('/auth'))) {
        this.isAuthenticated = true;
        logger.logSuccess('Google OAuth login successful', { url: finalUrl });
        return true;
      }

      // Check for any error messages
      const errorElements = await this.page.observe({
        instruction: 'Look for any error messages, authentication failures, or login issues',
        ...this.getModelConfig()
      });

      if (errorElements && errorElements.length > 0) {
        throw new AuthenticationError(`OAuth login failed: ${errorElements.join(', ')}`);
      }

      // If we're still on a login-related page, authentication failed
      if (finalUrl.includes('/login') || finalUrl.includes('accounts.google.com')) {
        throw new AuthenticationError('OAuth login failed: Still on authentication page');
      }

      this.isAuthenticated = true;
      logger.logSuccess('Login process completed');
      return true;

    } catch (error) {
      logger.logError('Google OAuth login failed', error as Error);
      
      // Take screenshot for debugging
      try {
        if (this.page) {
          await this.page.screenshot({ path: 'debug-oauth-failed.png' });
          logger.debug('OAuth failure screenshot saved');
        }
      } catch (screenshotError) {
        logger.debug('Failed to take failure screenshot', screenshotError);
      }

      throw error;
    }
  }

  /**
   * Navigate to specific workspace
   */
  async navigateToWorkspace(): Promise<boolean> {
    try {
      if (!this.page) {
        throw new AuthenticationError('Page not initialized');
      }

      const workspaceUrl = `${this.config.plain.baseUrl}/workspace/${this.config.plain.workspaceId}`;
      logger.logStep('Navigating to workspace', { workspaceId: this.config.plain.workspaceId });

      await this.page.goto(workspaceUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      
      logger.logSuccess('Navigated to workspace');
      return true;
    } catch (error) {
      logger.logError('Failed to navigate to workspace', error as Error);
      throw error;
    }
  }

  /**
   * Complete authentication flow with retry logic
   */
  async authenticate(): Promise<AuthResult> {
    logger.logStep('Starting authentication flow with persistent context');

    if (!this.stagehand) {
      await this.initialize();
    }

    // First, check if we're already authenticated via the persistent context
    const alreadyAuthenticated = await this.checkExistingAuthentication();
    
    if (alreadyAuthenticated) {
      logger.logSuccess('Authentication completed via persistent context', {
        sessionId: this.sessionId,
        contextId: this.contextId,
        workspaceId: this.config.plain.workspaceId,
      });
      
      return {
        success: true,
        sessionId: this.sessionId,
        isAuthenticated: this.isAuthenticated,
      };
    }

    // If not authenticated, proceed with manual authentication
    logger.logStep('Persistent context has no saved authentication - proceeding with manual login');
    
    // Navigate to the target analytics page to trigger authentication
    await this.navigateToLogin();

    // Use manual authentication as the default approach
    const manualSuccess = await this.handleManualAuth();
    
    if (manualSuccess) {
      // Check if we're already in the right place, if not navigate to workspace
      const currentUrl = this.page?.url() || '';
      const needsNavigation = !currentUrl.includes('/workspace/') && 
                             !currentUrl.includes('/insights/reporting/') && 
                             !currentUrl.includes('/dashboard');
      
      if (needsNavigation) {
        logger.info('Navigating to workspace to ensure we\'re in the right location...');
        await this.navigateToWorkspace();
      } else {
        logger.info('Already in the correct workspace location - skipping navigation');
      }
      
      logger.logSuccess('Manual authentication completed successfully', {
        sessionId: this.sessionId,
        workspaceId: this.config.plain.workspaceId,
      });
      
      return {
        success: true,
        sessionId: this.sessionId,
        isAuthenticated: this.isAuthenticated,
      };
    } else {
      throw new AuthenticationError('Manual authentication failed or timed out');
    }
  }

  /**
   * Check if currently authenticated
   */
  async checkAuthentication(): Promise<boolean> {
    try {
      if (!this.page) {
        return false;
      }

      const currentUrl = this.page.url();
      
      // Check if we're in the workspace
      if (currentUrl.includes(`/workspace/${this.config.plain.workspaceId}`)) {
        this.isAuthenticated = true;
        return true;
      }

      // Try to navigate to workspace to test authentication
      await this.navigateToWorkspace();
      return this.isAuthenticated;

    } catch (error) {
      logger.debug('Authentication check failed', error);
      this.isAuthenticated = false;
      return false;
    }
  }

  /**
   * Re-authenticate if session expired
   */
  async ensureAuthenticated(): Promise<boolean> {
    if (!this.isAuthenticated || !(await this.checkAuthentication())) {
      logger.logStep('Re-authentication required');
      await this.authenticate();
    }
    return this.isAuthenticated;
  }

  /**
   * Get current page instance
   */
  getPage(): any {
    if (!this.page) {
      throw new AuthenticationError('Page not initialized. Call authenticate() first.');
    }
    return this.page;
  }

  /**
   * Get session ID
   */
  getSessionId(): string | null {
    return this.sessionId;
  }

  /**
   * Close the browser session
   */
  async close(): Promise<void> {
    try {
      if (this.stagehand) {
        await this.stagehand.close();
        logger.logSuccess('Browser session closed', { sessionId: this.sessionId });
      }
    } catch (error) {
      logger.logError('Failed to close browser session', error as Error);
    } finally {
      this.stagehand = null;
      this.page = null;
      this.isAuthenticated = false;
      this.sessionId = null;
    }
  }

  /**
   * Handle potential 2FA or additional verification steps
   */
  async handle2FA(): Promise<boolean> {
    try {
      if (!this.page) {
        throw new AuthenticationError('Page not initialized');
      }

      const currentUrl = this.page.url();
      logger.logStep('Authentication challenge detected - switching to manual mode', { url: currentUrl });
      
      // Take screenshot for reference
      await this.page.screenshot({ path: 'debug-auth-challenge.png' });
      
      // Switch to manual authentication mode
      return this.handleManualAuth();
      
    } catch (error) {
      logger.logError('2FA handling failed', error as Error);
      throw error;
    }
  }

  /**
   * Handle manual authentication intervention
   */
  async handleManualAuth(): Promise<boolean> {
    try {
      if (!this.page) {
        throw new AuthenticationError('Page not initialized');
      }

      const currentUrl = this.page.url();
      
      // Display prominent manual authentication instructions
      logger.info('');
      logger.info('╭─────────────────────────────────────────────────────────────╮');
      logger.info('│                🔐 MANUAL AUTHENTICATION REQUIRED            │');
      logger.info('╰─────────────────────────────────────────────────────────────╯');
      logger.info('');
      
      // Get the Browserbase session URLs
      if (this.sessionId) {
        const liveViewUrl = `https://www.browserbase.com/sessions/${this.sessionId}`;
        const debugUrl = `https://www.browserbase.com/devtools/inspector.html?wss=connect.browserbase.com/debug/${this.sessionId}/devtools/page`;

        logger.info('📱 CLICK HERE TO AUTHENTICATE:');
        logger.info(`   🔗 ${liveViewUrl}`);
        logger.info('');
        logger.info('📋 COMPLETE AUTHENTICATION STEPS:');
        logger.info('   1️⃣  Click the Live View URL above');
        logger.info('   2️⃣  Click "Sign in with Google" button');
        logger.info('   3️⃣  Enter your email and click "Next"');
        logger.info('   4️⃣  Enter your password and click "Next"');
        logger.info('   5️⃣  Complete 2FA if prompted');
        logger.info('   6️⃣  Wait until you reach Plain.app dashboard');
        logger.info('   7️⃣  The scraper will automatically continue!');
        logger.info('');
        logger.info('🔧 Advanced Debug URL (if needed):');
        logger.info(`   ${debugUrl}`);
        logger.info('');
        logger.info('⏱️  Waiting up to 5 minutes for authentication completion...');
        logger.info('');
      } else {
        logger.warn('No session ID available for Live View');
      }

      // Wait for user to complete authentication manually
      const startTime = Date.now();
      const timeout = 300000; // 5 minutes
      let lastUrl = currentUrl;
      let checkCount = 0;
      
      while (Date.now() - startTime < timeout) {
        await new Promise(resolve => setTimeout(resolve, 7000)); // Check every 7 seconds
        checkCount++;
        
        try {
          const newUrl = this.page.url();
          
          // Log URL changes to show progress with more detail
          if (newUrl !== lastUrl) {
            let pageDescription = 'Unknown page';
            
            if (newUrl.includes('accounts.google.com/signin/identifier')) {
              pageDescription = 'Google Email Entry';
            } else if (newUrl.includes('accounts.google.com/signin/challenge/pwd')) {
              pageDescription = 'Google Password Entry';
            } else if (newUrl.includes('accounts.google.com/signin/challenge')) {
              pageDescription = 'Google 2FA/Challenge';
            } else if (newUrl.includes('accounts.google.com/signin/oauth/consent')) {
              pageDescription = 'Google OAuth Consent';
            } else if (newUrl.includes('auth.plain.com')) {
              pageDescription = 'Plain.app Auth Redirect';
            } else if (newUrl.includes('app.plain.com')) {
              pageDescription = 'Plain.app Dashboard';
            } else if (newUrl.includes('accounts.google.com')) {
              pageDescription = 'Google Auth (other)';
            }
            
            logger.info(`🔄 Navigation: ${pageDescription}`);
            lastUrl = newUrl;
          }
          
          // Show periodic status updates
          if (checkCount % 20 === 0) { // Every minute
            const elapsed = Math.round((Date.now() - startTime) / 1000);
            const remaining = Math.round((timeout - (Date.now() - startTime)) / 1000);
            logger.info(`⏰ Still waiting for authentication... (${elapsed}s elapsed, ${remaining}s remaining)`);
          }
          
          // Only consider authentication complete when we're actually on Plain.app (not Google)
          // and have reached the workspace/dashboard/analytics pages
          if (newUrl.includes('app.plain.com') && 
              (newUrl.includes('/workspace/') || newUrl.includes('/dashboard') || 
               newUrl.includes('/insights/reporting/'))) {
            logger.info('');
            logger.info('🎉 SUCCESS! Authentication completed!');
            logger.info('✅ Now logged into Plain.app - continuing with data extraction...');
            this.isAuthenticated = true;
            return true;
          }
          
          // Don't complete authentication if we're still on Google auth pages
          if (newUrl.includes('accounts.google.com')) {
            // Still in Google OAuth flow - continue waiting
            if (checkCount % 40 === 0) { // Every 2 minutes, give a status update
              logger.info('🔐 Still completing Google authentication - please continue with password/2FA...');
            }
          }
          
          // Check for common error pages
          if (newUrl.includes('error') || newUrl.includes('denied') || newUrl.includes('blocked')) {
            logger.warn('⚠️  Authentication error detected - please check the Live View');
          }
          
        } catch (pageError) {
          // Page might be navigating, continue waiting
          if (checkCount % 30 === 0) { // Log less frequently for page errors
            logger.debug('Page navigation in progress...', { 
              error: (pageError as Error).message 
            });
          }
        }
      }
      
      // Timeout reached
      logger.error('');
      logger.error('⏰ Authentication timeout reached (5 minutes)');
      logger.error('   Please try running the scraper again and complete authentication faster');
      throw new AuthenticationError('Manual authentication timeout - please complete authentication within 5 minutes');
      
    } catch (error) {
      const err = error as Error;
      logger.error('Manual authentication failed', { error: err.message, stack: err.stack });
      throw new AuthenticationError(`Manual authentication failed: ${err.message}`);
    }
  }

  /**
   * Use Browserbase session persistence for manual login
   * This allows you to login once manually and reuse the session
   */
  async useManualLogin(): Promise<boolean> {
    try {
      logger.logStep('Starting manual login process');
      logger.info('Please complete the login manually in the browser session');
      
      // Navigate to login page
      await this.navigateToLogin();
      
      // Take screenshot
      if (this.page) {
        await this.page.screenshot({ path: 'manual-login-required.png' });
      }
      
      // Get session live view URL for manual intervention
      const sessionUrl = `https://www.browserbase.com/sessions/${this.sessionId}`;
      logger.info(`Manual login required. Please visit: ${sessionUrl}`);
      logger.info('Complete the Google OAuth flow manually, then the scraper will continue...');
      
      // Wait for manual completion (check every 10 seconds for up to 10 minutes)
      const maxWaitTime = 10 * 60 * 1000; // 10 minutes
      const checkInterval = 10 * 1000; // 10 seconds
      const startTime = Date.now();
      
      while (Date.now() - startTime < maxWaitTime) {
        await RetryUtils.sleep(checkInterval);
        
        if (!this.page) {
          throw new AuthenticationError('Page not initialized');
        }

        const currentUrl = this.page.url();
        logger.debug('Checking login status', { url: currentUrl });
        
        // Check if we're successfully logged in
        if (currentUrl.includes('/workspace/') || 
            (currentUrl.includes('plain.com') && !currentUrl.includes('/login'))) {
          this.isAuthenticated = true;
          logger.logSuccess('Manual login completed successfully');
          return true;
        }
      }
      
      throw new AuthenticationError('Manual login timeout - please complete login within 10 minutes');
      
    } catch (error) {
      logger.logError('Manual login process failed', error as Error);
      throw error;
    }
  }

  /**
   * Take screenshot for debugging
   */
  async takeScreenshot(filename: string = 'debug-screenshot.png'): Promise<string | null> {
    try {
      if (this.page) {
        await this.page.screenshot({ path: filename });
        logger.debug('Screenshot saved', { filename });
        return filename;
      }
    } catch (error) {
      logger.debug('Failed to take screenshot', error);
    }
    return null;
  }
}

export default PlainAuthenticator;
