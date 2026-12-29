/**
 * Blockchain Service
 *
 * Handles all interactions with the Hyperledger Fabric blockchain network
 * for immutable threat logging and verification
 */

import { Gateway, Wallets } from 'fabric-network';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class BlockchainService {
  constructor() {
    this.channelName = process.env.FABRIC_CHANNEL_NAME || 'usod-channel';
    this.chaincodeName = process.env.FABRIC_CHAINCODE_NAME || 'threat-logger';
    this.walletPath =
      process.env.FABRIC_WALLET_PATH ||
      path.resolve(__dirname, '../../../blockchain/wallets');
    this.connectionProfilePath =
      process.env.FABRIC_CCP_PATH ||
      path.resolve(__dirname, '../config/connection-profile.json');
    this.identity = process.env.FABRIC_IDENTITY || 'admin';

    console.log('🔗 Blockchain Service initialized');
    console.log(`   Channel: ${this.channelName}`);
    console.log(`   Chaincode: ${this.chaincodeName}`);
    console.log(`   Wallet: ${this.walletPath}`);
    console.log(`   Connection Profile: ${this.connectionProfilePath}`);
  }

  /**
   * Connect to the blockchain network
   */
  async connect() {
    try {
      const connectionProfile = JSON.parse(
        fs.readFileSync(this.connectionProfilePath, 'utf8')
      );

      const wallet = await Wallets.newFileSystemWallet(this.walletPath);

      const identity = await wallet.get(this.identity);
      if (!identity) {
        throw new Error(
          `Identity ${this.identity} not found in wallet at ${this.walletPath}. Run enrollment first.`
        );
      }

      const gateway = new Gateway();

      await gateway.connect(connectionProfile, {
        wallet,
        identity: this.identity,
        discovery: { enabled: false, asLocalhost: false }
      });

      return gateway;
    } catch (error) {
      console.error('❌ Failed to connect to blockchain:', error.message);
      throw error;
    }
  }

  /**
   * Get the smart contract instance
   */
  async getContract() {
    try {
      const gateway = await this.connect();
      const network = await gateway.getNetwork(this.channelName);
      const contract = network.getContract(this.chaincodeName);

      return { gateway, contract };
    } catch (error) {
      console.error('❌ Failed to get contract:', error.message);
      throw error;
    }
  }

  /**
   * Calculate SHA256 hash of threat data
   */
  calculateHash(threatData) {
    const coreData = {
      type: threatData.type || threatData.action || 'unknown',
      severity: threatData.severity || 'medium',
      sourceIP: threatData.sourceIP || threatData.details?.sourceIP || 'unknown',
      destinationIP: threatData.destinationIP || threatData.details?.destinationIP || 'unknown',
      timestamp: threatData.timestamp || threatData.details?.timestamp || new Date().toISOString()
    };

    const dataString = JSON.stringify(coreData);
    return crypto.createHash('sha256').update(dataString).digest('hex');
  }

  /**
   * Log a threat to the blockchain
   */
  async logThreat(threat) {
    let gateway;

    try {
      const result = await this.getContract();
      gateway = result.gateway;
      const contract = result.contract;

      const threatDetails = {
        type: threat.action || threat.threat_type || 'unknown',
        severity: threat.severity || 'medium',
        sourceIP: threat.details?.sourceIP || threat.details?.source_ip || 'unknown',
        destinationIP: threat.details?.destinationIP || threat.details?.destination_ip || 'unknown',
        timestamp: threat.timestamp?.toISOString() || new Date().toISOString(),
        sourcePort: threat.details?.sourcePort || threat.details?.source_port || 0,
        destinationPort: threat.details?.destinationPort || threat.details?.destination_port || 0,
        protocol: threat.details?.protocol || 'UNKNOWN',
        description: threat.details?.description || ''
      };

      const hash = this.calculateHash(threatDetails);
      const logType = threat.logType || 'threat';
      const detector = threat.detector || 'system';

      try {
        await contract.submitTransaction(
          'CreateThreatLog',
          threat._id.toString(),
          logType,
          JSON.stringify(threatDetails),
          hash,
          threat.timestamp?.toISOString() || new Date().toISOString(),
          detector
        );
      } catch (submitError) {
        if (!submitError.responses || !submitError.errors || submitError.errors.length > 0) {
          throw submitError;
        }
      }

      await new Promise(resolve => setTimeout(resolve, 1000));

      const verifyResponse = await contract.evaluateTransaction('ReadThreatLog', threat._id.toString());
      const result_data = JSON.parse(verifyResponse.toString());

      return {
        success: true,
        txId: result_data.logId,
        hash: hash,
        blockchainData: result_data
      };
    } catch (error) {
      process.stderr.write(`\n❌❌❌ [CRITICAL BlockchainService ERROR] ❌❌❌\n`);
      process.stderr.write(`   → Error type: ${error.constructor.name}\n`);
      process.stderr.write(`   → Error message: ${error.message || 'NO MESSAGE'}\n`);

      if (error.responses) {
        process.stderr.write(`   → Responses: ${JSON.stringify(error.responses, null, 2)}\n`);
      }
      if (error.errors) {
        process.stderr.write(`   → Errors array: ${JSON.stringify(error.errors, null, 2)}\n`);
      }

      process.stderr.write(`   → Error string: ${error.toString()}\n`);
      process.stderr.write(`   → Error stack:\n${error.stack || 'NO STACK'}\n`);
      process.stderr.write(`❌❌❌ END ERROR ❌❌❌\n\n`);

      return {
        success: false,
        error: error.message
      };
    } finally {
      if (gateway) {
        gateway.disconnect();
      }
    }
  }

  /**
   * Retrieve a threat log from blockchain
   */
  async getThreatLog(logId) {
    let gateway;

    try {
      const result = await this.getContract();
      gateway = result.gateway;
      const contract = result.contract;

      const response = await contract.evaluateTransaction('ReadThreatLog', logId);
      const threatLog = JSON.parse(response.toString());

      return {
        success: true,
        data: threatLog
      };
    } catch (error) {
      console.error('❌ Failed to retrieve threat from blockchain:', error.message);

      return {
        success: false,
        error: error.message
      };
    } finally {
      if (gateway) {
        gateway.disconnect();
      }
    }
  }

  /**
   * Verify the integrity of a threat log
   */
  async verifyThreatLog(logId, currentThreatData) {
    let gateway;

    try {
      const result = await this.getContract();
      gateway = result.gateway;
      const contract = result.contract;

      const reconstructedThreatData = this.reconstructThreatDataForVerification(currentThreatData);
      const currentHash = this.calculateHash(reconstructedThreatData);

      const response = await contract.evaluateTransaction(
        'VerifyThreatLog',
        logId,
        currentHash
      );

      const verification = JSON.parse(response.toString());

      return {
        success: true,
        valid: verification.valid,
        originalHash: verification.storedHash,
        currentHash: verification.providedHash,
        logId: verification.logId,
        timestamp: verification.timestamp,
        reconstructedData: reconstructedThreatData
      };
    } catch (error) {
      console.error('❌ Failed to verify threat:', error.message);

      return {
        success: false,
        error: error.message
      };
    } finally {
      if (gateway) {
        gateway.disconnect();
      }
    }
  }

  /**
   * Reconstruct threat data for verification
   */
  reconstructThreatDataForVerification(threatObject) {
    const threatDetails = threatObject.threatDetails || threatObject;
    const timestamp = threatObject.timestamp || threatDetails.timestamp || 'unknown';

    return {
      type: threatDetails.type || 'unknown',
      severity: threatDetails.severity || 'medium',
      sourceIP: threatDetails.sourceIP || 'unknown',
      destinationIP: threatDetails.destinationIP || 'unknown',
      timestamp: timestamp
    };
  }

  /**
   * Get all threats from blockchain
   */
  async getAllThreats() {
    let gateway;

    try {
      const result = await this.getContract();
      gateway = result.gateway;
      const contract = result.contract;

      const response = await contract.evaluateTransaction('GetAllThreats');
      const threats = JSON.parse(response.toString());

      return {
        success: true,
        data: threats
      };
    } catch (error) {
      console.error('❌ Failed to get threats from blockchain:', error.message);

      return {
        success: false,
        error: error.message
      };
    } finally {
      if (gateway) {
        gateway.disconnect();
      }
    }
  }

  /**
   * Get blockchain statistics
   */
  async getStats() {
    let gateway;

    try {
      const result = await this.getContract();
      gateway = result.gateway;
      const contract = result.contract;

      const response = await contract.evaluateTransaction('GetThreatStats');
      const stats = JSON.parse(response.toString());

      return {
        success: true,
        data: stats
      };
    } catch (error) {
      console.error('❌ Failed to get blockchain stats:', error.message);

      return {
        success: false,
        error: error.message
      };
    } finally {
      if (gateway) {
        gateway.disconnect();
      }
    }
  }

  /**
   * Check if blockchain service is available
   */
  async isAvailable() {
    try {
      const gateway = await this.connect();
      gateway.disconnect();
      return true;
    } catch (error) {
      console.warn('⚠️  Blockchain service not available:', error.message);
      return false;
    }
  }
}

const blockchainService = new BlockchainService();
export default blockchainService;