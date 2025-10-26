pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";


contract MusicRoyaltyFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public isProvider;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    struct Batch {
        uint256 id;
        bool isOpen;
        uint256 totalEncryptedPlays;
        uint256 numStreams;
    }
    uint256 public currentBatchId;
    mapping(uint256 => Batch) public batches;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event Paused(address account);
    event Unpaused(address account);
    event CooldownSecondsSet(uint256 oldCooldownSeconds, uint256 newCooldownSeconds);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId, uint256 totalEncryptedPlays, uint256 numStreams);
    event EncryptedPlaysSubmitted(address indexed provider, uint256 indexed batchId, euint32 encryptedPlays);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint256 totalPlays);

    error NotOwner();
    error NotProvider();
    error PausedState();
    error CooldownActive();
    error BatchNotOpen();
    error InvalidBatch();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidProof();
    error AlreadyProcessed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert PausedState();
        _;
    }

    modifier submissionRateLimited() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastSubmissionTime[msg.sender] = block.timestamp;
        _;
    }

    modifier decryptionRateLimited() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        _;
    }

    constructor() {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
        _initIfNeeded();
    }

    function _initIfNeeded() internal {
        if (!FHE.isInitialized()) {
            FHE.initialize();
        }
    }

    function _requireInitialized() internal view {
        if (!FHE.isInitialized()) {
            revert("FHE not initialized");
        }
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        isProvider[provider] = true;
        emit ProviderAdded(provider);
    }

    function removeProvider(address provider) external onlyOwner {
        delete isProvider[provider];
        emit ProviderRemoved(provider);
    }

    function setPaused(bool _paused) external onlyOwner {
        if (_paused) {
            paused = true;
            emit Paused(msg.sender);
        } else {
            paused = false;
            emit Unpaused(msg.sender);
        }
    }

    function setCooldownSeconds(uint256 newCooldownSeconds) external onlyOwner {
        uint256 oldCooldownSeconds = cooldownSeconds;
        cooldownSeconds = newCooldownSeconds;
        emit CooldownSecondsSet(oldCooldownSeconds, newCooldownSeconds);
    }

    function openBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        batches[currentBatchId] = Batch({
            id: currentBatchId,
            isOpen: true,
            totalEncryptedPlays: 0, // FHE.asEuint32(0) is not a uint256
            numStreams: 0
        });
        emit BatchOpened(currentBatchId);
    }

    function closeBatch() external onlyOwner whenNotPaused {
        Batch storage batch = batches[currentBatchId];
        if (!batch.isOpen) revert BatchNotOpen();
        batch.isOpen = false;
        emit BatchClosed(batch.id, batch.totalEncryptedPlays, batch.numStreams);
    }

    function submitEncryptedPlays(euint32 encryptedPlays) external onlyProvider whenNotPaused submissionRateLimited {
        _requireInitialized();
        Batch storage batch = batches[currentBatchId];
        if (!batch.isOpen) revert BatchNotOpen();

        batch.totalEncryptedPlays = FHE.add(euint32(batch.totalEncryptedPlays), encryptedPlays).toBytes32();
        batch.numStreams++;
        emit EncryptedPlaysSubmitted(msg.sender, currentBatchId, encryptedPlays);
    }

    function requestBatchTotalPlaysDecryption() external onlyOwner whenNotPaused decryptionRateLimited {
        _requireInitialized();
        Batch storage batch = batches[currentBatchId];
        if (batch.isOpen) revert BatchNotOpen(); // Must be closed to finalize
        if (batch.numStreams == 0) revert InvalidBatch(); // No streams to process

        euint32 encryptedTotalPlays = FHE.asEuint32(batch.totalEncryptedPlays);
        bytes32[] memory cts = new bytes32[](1);
        cts[0] = encryptedTotalPlays.toBytes32();

        bytes32 stateHash = _hashCiphertexts(cts);
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);

        decryptionContexts[requestId] = DecryptionContext({
            batchId: batch.id,
            stateHash: stateHash,
            processed: false
        });

        emit DecryptionRequested(requestId, batch.id);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal view returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) {
            revert ReplayAttempt();
        }
        // Security: Replay protection ensures a callback for a given requestId is processed only once.

        Batch storage batch = batches[decryptionContexts[requestId].batchId];
        if (batch.numStreams == 0) {
            revert InvalidBatch(); // Should not happen if requestBatchTotalPlaysDecryption is called correctly
        }

        euint32 encryptedTotalPlays = FHE.asEuint32(batch.totalEncryptedPlays);
        bytes32[] memory currentCts = new bytes32[](1);
        currentCts[0] = encryptedTotalPlays.toBytes32();
        bytes32 currentHash = _hashCiphertexts(currentCts);

        if (currentHash != decryptionContexts[requestId].stateHash) {
            revert StateMismatch();
        }
        // Security: State hash verification ensures that the contract state (specifically, the ciphertexts
        // that were intended for decryption) has not changed between the requestDecryption call
        // and the execution of this callback. This prevents scenarios where an attacker might try to
        // alter the data after a decryption request but before it's processed.

        FHE.checkSignatures(requestId, cleartexts, proof);
        // Security: Proof verification ensures the cleartexts are authentic and correctly decrypted
        // by the FHE decryption service.

        uint256 totalPlays = abi.decode(cleartexts, (uint32));

        decryptionContexts[requestId].processed = true;
        // Security: Marking as processed prevents re-entrancy or re-processing of this specific requestId.

        emit DecryptionCompleted(requestId, decryptionContexts[requestId].batchId, totalPlays);
    }
}