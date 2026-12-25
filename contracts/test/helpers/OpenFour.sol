// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// The slice of the deployed OpenFour proxies that the fork test talks to. Signatures follow
/// OpenFour's published fork-deploy scripts and token source.
interface IOpenFourCoreLike {
    function owner() external view returns (address);
    function signer() external view returns (address);
    function setSigner(address signer_) external;
    function wrappedNative() external view returns (address);
    function createToken(bytes calldata createArgs, bytes calldata signature) external payable returns (address);
    function buyByBudget(address token, uint256 maxPay, uint256 minOut, uint256 options, bytes calldata proof)
        external
        payable;
}

interface ITaxTokenLike {
    function founder() external view returns (address);
    function dispatchTax() external;
    function minDispatchQuote() external view returns (uint256);
    function totalSupply() external view returns (uint256);
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

interface IForwardVaultLike {
    function clonedVault() external view returns (address);
    function template() external view returns (address);
}

interface IWrappedNativeLike {
    function deposit() external payable;
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// Mirrors the create payload of OpenFour's create-test-preset.js.
struct InitParams {
    string name;
    string symbol;
    string tokenUri;
    uint256 maxSupply;
    uint256 saleAmount;
    uint256 raiseAmount;
    address quoteAsset;
    bytes32 tokenSalt;
    bytes tokenParams;
    bytes vaultParams;
    bytes curveParams;
    bytes tradeParams;
    bytes migrateParams;
    bytes customDataParams;
}

struct CreateArgs {
    uint256 requestId;
    uint256 presetId;
    uint256 validTimestamp;
    uint256 createFee;
    uint256 presaleQuote;
    bool antiSniperEnabled;
    address partner;
    InitParams initParams;
}

/// Field order of the Bonding Tax preset's "token" module schema, as served by OpenFourTools.
struct TaxParams {
    address founder;
    uint256 buyFeeRate;
    uint256 sellFeeRate;
    uint256 rateFounder;
    uint256 rateHolder;
    uint256 rateBurn;
    uint256 rateLiquidity;
    uint256 minShare;
    bytes32 taxVaultTypeId;
    bytes taxVaultInitParams;
}

/// ForwardVault decodes its params as one struct, so the encoding starts with an offset word.
/// `abi.encode(template, initData)` as two separate arguments reverts without any reason.
struct ForwardVaultInit {
    address template;
    bytes initData;
}
